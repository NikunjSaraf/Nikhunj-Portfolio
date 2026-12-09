"""Turn data/resume.json into the chunks that get embedded and retrieved.

The authority for everything here is docs/04-data-model.md §3. Three rules
carry most of the weight:

1. EVERY CHUNK GETS A CONTEXTUAL HEADER. A passage pulled from the middle of a
   story reads "I moved embeddings to a local quantised model…" — which job
   was that? The text does not say. Prefixing the header means the embedding
   carries the context, so "what did he do at Be The Bank?" matches, and the
   chunk is self-describing when rendered as a citation.

   What is embedded and what is displayed must be the SAME string, or
   citations will not match answers.

2. chunkId IS "<section>.<sourceId>#<ordinal>" AND IT IS THE UPSERT KEY. The
   same content always produces the same id, so re-running ingestion updates
   in place instead of duplicating (ADR-0004).

3. profile.contact IS NEVER READ. Not filtered later — never read. A model
   cannot reveal what it was never given, which is why the guarantee lives
   here rather than in a prompt instruction.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Any

# The exclusion, as a path rather than a field name, so a `contact` key
# appearing elsewhere is not silently skipped too.
RAG_EXCLUDED_PATHS = frozenset({"profile.contact"})

# From §3. Deliberately approximate: see `estimate_tokens`.
TARGET_TOKENS = 320
MIN_TOKENS = 30
OVERLAP_TOKENS = 50
HIGHLIGHTS_PER_CHUNK = 6

SECTION_LABELS = {
    "language": "Languages",
    "framework": "Frameworks",
    "database": "Databases",
    "infrastructure": "Cloud & Infrastructure",
    "ai-ml": "AI & Machine Learning",
    "tooling": "Tooling",
    "practice": "Practices",
    "soft-skill": "Ways of working",
}

_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


@dataclass(slots=True)
class Chunk:
    chunk_id: str
    source_id: str
    section: str
    ordinal: int
    text: str
    token_count: int
    metadata: dict[str, Any] = field(default_factory=dict)


def estimate_tokens(text: str) -> int:
    """Words x 1.33.

    Not a real tokenizer. Loading one just to decide where to split costs a
    model download and ~100ms per call, to refine a number that only chooses
    between "one chunk" and "two". English averages ~0.75 words per token, and
    being 10% out moves a boundary by a sentence.

    If chunk sizes ever need to be tuned precisely, replace this with the
    fastembed tokenizer — the call sites do not change.
    """
    return int(len(text.split()) * 1.33)


def _month(value: str | None) -> str:
    """'2025-10' -> 'Oct 2025'. None means current, never a sentinel date."""
    if not value:
        return "Present"
    parts = value.split("-")
    if len(parts) < 2:
        return value
    year, month = parts[0], parts[1]
    try:
        return f"{_MONTHS[int(month) - 1]} {year}"
    except (ValueError, IndexError):
        return value


_ORDINAL_SUFFIX = {1: "st", 2: "nd", 3: "rd"}


def _ordinal(n: int) -> str:
    """1 -> '1st'. Written into the chunk so the model reads an ordinal, not a digit."""
    if 10 <= n % 100 <= 20:  # 11th, 12th, 13th — not 11st
        return f"{n}th"
    return f"{n}{_ORDINAL_SUFFIX.get(n % 10, 'th')}"


def _range(start: str | None, end: str | None) -> str:
    return f"{_month(start)} – {_month(end)}" if start else ""


def split_prose(text: str, header: str) -> list[str]:
    """Split long prose on paragraph, then sentence, never mid-word.

    Overlap applies to PROSE ONLY. Structured items — a role, an award, a skill
    category — are complete thoughts; overlapping them would put the same
    sentence in two chunks competing for the same retrieval slot.

    Splitting mid-sentence measurably hurts retrieval, so sentence boundaries
    are the smallest unit used.
    """
    budget = TARGET_TOKENS - estimate_tokens(header)
    if estimate_tokens(text) <= budget:
        return [text]

    paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
    pieces: list[str] = []
    current = ""

    for para in paragraphs:
        candidate = f"{current}\n\n{para}" if current else para
        if estimate_tokens(candidate) <= budget:
            current = candidate
            continue

        if current:
            pieces.append(current)

        # One paragraph over budget on its own: fall back to sentences.
        if estimate_tokens(para) > budget:
            sentences = re.split(r"(?<=[.!?])\s+", para)
            current = ""
            for sentence in sentences:
                cand = f"{current} {sentence}".strip()
                if estimate_tokens(cand) <= budget:
                    current = cand
                else:
                    if current:
                        pieces.append(current)
                    current = sentence
        else:
            current = para

    if current:
        pieces.append(current)

    # Overlap: carry the tail of each piece into the next, so a sentence
    # straddling a boundary is still retrievable from either side.
    if len(pieces) > 1 and OVERLAP_TOKENS:
        overlapped = [pieces[0]]
        for prev, nxt in pairwise(pieces):
            tail_words = prev.split()[-int(OVERLAP_TOKENS / 1.33) :]
            overlapped.append(f"{' '.join(tail_words)} {nxt}".strip())
        pieces = overlapped

    # A fragment below the useful minimum is noise competing for a slot;
    # merge it back into its neighbour.
    merged: list[str] = []
    for piece in pieces:
        if merged and estimate_tokens(piece) < MIN_TOKENS:
            merged[-1] = f"{merged[-1]} {piece}"
        else:
            merged.append(piece)

    return merged


class _Builder:
    """Accumulates chunks and keeps the per-source ordinal counters."""

    def __init__(self) -> None:
        self.chunks: list[Chunk] = []
        self._ordinals: dict[tuple[str, str], int] = {}

    def add(
        self,
        section: str,
        source_id: str,
        header: str,
        body: str,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        body = (body or "").strip()
        if not body:
            return

        key = (section, source_id)
        ordinal = self._ordinals.get(key, 0)
        self._ordinals[key] = ordinal + 1

        # Header and body joined once, here. Everything downstream — the
        # embedder, Qdrant, the citation shown in the UI — uses this exact
        # string. They must not diverge.
        #
        # An empty header means the body already is the whole text, which is
        # how FAQ chunks are built: see the faq section in build_chunks.
        text = f"{header}\n{body}" if header else body

        self.chunks.append(
            Chunk(
                chunk_id=f"{section}.{source_id}#{ordinal}",
                source_id=source_id,
                section=section,
                ordinal=ordinal,
                text=text,
                token_count=estimate_tokens(text),
                metadata=metadata or {},
            )
        )

    def add_prose(
        self,
        section: str,
        source_id: str,
        header: str,
        prose: str,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        for piece in split_prose(prose, header):
            self.add(section, source_id, header, piece, metadata)


def build_chunks(resume: dict[str, Any]) -> list[Chunk]:
    """The whole resume, as chunks. Pure: no network, no clock, no randomness.

    That purity is why this is the easiest part of the pipeline to test and
    the easiest to trust.
    """
    b = _Builder()
    profile = resume.get("profile", {})
    name = profile.get("name", "")
    skills_by_id = {s["id"]: s for s in resume.get("skills", []) if s.get("id")}

    def skill_names(ids: list[str] | None) -> list[str]:
        return [skills_by_id.get(i, {}).get("name", i) for i in (ids or [])]

    # --- profile -----------------------------------------------------------
    # profile.contact is not referenced anywhere in this function. That is the
    # guarantee, and it is enforced by absence rather than by a filter.
    headline = profile.get("headline", "")
    b.add(
        "profile",
        "profile",
        f"About {name} — {headline}",
        profile.get("summary", ""),
        {"title": f"About {name}", "anchor": "about"},
    )
    if profile.get("story"):
        b.add_prose(
            "profile",
            "profile",
            f"About {name} — background",
            profile["story"],
            {"title": f"About {name}", "anchor": "about"},
        )

    # --- experience --------------------------------------------------------
    #
    # RECENCY IS WRITTEN INTO THE TEXT, ON PURPOSE.
    #
    # "Where does he work now?" is the most common question a recruiter asks
    # and it was the worst-performing intent in the probe set: 4/14 phrasings
    # found the right role. The reason is that an embedding has no concept of
    # time. "Oct 2025 – Present" and "Dec 2020 – Dec 2022" are both just date
    # tokens; nothing in either one is closer to the word "current" than the
    # other, so the model answered with whichever role happened to rank.
    #
    # Ordering by date at query time cannot fix it either, because the role
    # has to be RETRIEVED before anything can sort it.
    #
    # So the fact is stated in the chunk, in the words people actually use.
    # "current role", "currently works", "present position" are now lexically
    # and semantically present on exactly the one role that is current — which
    # BM25 and the dense model can both find.
    # Newest first. "previous" and "first" are positions in this ordering, and
    # they are questions people ask as often as "current" — they failed in the
    # probe set for the same reason, so they get the same treatment.
    experience = resume.get("experience", [])
    by_recency = sorted(experience, key=lambda e: e.get("startDate") or "", reverse=True)
    order = {e["id"]: i for i, e in enumerate(by_recency)}
    last_index = len(by_recency) - 1

    for item in experience:
        sid = item["id"]
        period = _range(item.get("startDate"), item.get("endDate"))
        rank = order[sid]
        is_current = not item.get("endDate")
        is_previous = rank == 1
        is_first = rank == last_index

        standing = (
            "Current role"
            if is_current
            else "Previous role"
            if is_previous
            else "First role"
            if is_first
            else "Past role"
        )
        header = f"Experience — {standing} — {item['role']} at {item['company']} ({period})"
        meta = {
            "title": f"{item['role']} at {item['company']}",
            "subtitle": period,
            "dateStart": item.get("startDate"),
            "dateEnd": item.get("endDate"),
            "isCurrent": is_current,
            "skills": item.get("skills", []),
            "anchor": f"experience-{sid}",
        }

        # One sentence, phrased the way the question is asked. On the current
        # role this is what "now", "currently", "at the moment", "these days"
        # and "present employer" all land on; on past roles it is what keeps
        # them from being mistaken for it.
        if is_current:
            standing_line = (
                f"This is his current job: he currently works at {item['company']} "
                f"as {item['role']}, and has done since {_month(item.get('startDate'))}. "
                f"This is his present position, his latest and most recent role, "
                f"and where he works now."
            )
        else:
            was = (
                f"This is a previous job, not his current one: he worked at "
                f"{item['company']} as {item['role']} from {period}, and has since left."
            )
            if is_previous:
                was += (
                    " This is the role he held immediately before his current one — "
                    "his previous company."
                )
            if is_first:
                was += (
                    " This was his first job and the start of his career, "
                    "straight out of university."
                )
            standing_line = was

        summary = item.get("summary", "")
        b.add("experience", sid, header, f"{standing_line}\n{summary}".strip(), meta)

        if item.get("story"):
            b.add_prose("experience", sid, f"{header} — context", item["story"], meta)

        highlights = item.get("highlights", [])
        for i in range(0, len(highlights), HIGHLIGHTS_PER_CHUNK):
            batch = highlights[i : i + HIGHLIGHTS_PER_CHUNK]
            b.add("experience", sid, f"{header} — achievements", "\n".join(batch), meta)

    # --- the career timeline, as one chunk ---------------------------------
    #
    # ORDER IS A FACT, AND IT HAS TO LIVE SOMEWHERE.
    #
    # Each role chunk knows what it is ("Current role", "Previous role"), but
    # none of them knows the sequence. Asked "Where did he work before his
    # current job?" the model retrieved three correct roles and put them in
    # the wrong order — it answered Bombay Fintech, when Agile Soft Systems
    # sits between that and the current job. Every individual fact in the
    # answer was true and the answer was still wrong, which is the failure
    # mode that is hardest to notice and most embarrassing in front of a
    # recruiter.
    #
    # Ranking cannot fix this: the ordering is a property of the SET, so no
    # amount of retrieving the right members puts them in sequence. So the
    # sequence itself becomes a retrievable fact.
    # NUMBER THE ROLES THE WAY A PERSON COUNTS THEM.
    #
    # The first version of this chunk was a list numbered newest-first:
    #
    #     1. Be The Bank … 2. Agile Soft … 3. Bombay Fintech … 4. Decisive Edge
    #
    # Asked "What was his 3rd company?" the model read line 3 and answered
    # Bombay Fintech. But nobody counting someone's companies counts backwards
    # from the present — "his 3rd company" means the third one he JOINED,
    # which is Agile Soft Systems. The chunk was not wrong so much as a trap:
    # it offered ordinals that meant the opposite of their natural reading,
    # and the model walked straight into it.
    #
    # So ordinals now count from the start of the career, where a reader's
    # intuition puts them, and recency is expressed in words instead of
    # numbers. Both orderings are stated explicitly, because both get asked
    # about and leaving either implicit is what caused the bug.
    if by_recency:
        chronological = list(reversed(by_recency))
        total = len(chronological)
        lines = []

        for i, e in enumerate(chronological):
            nth = _ordinal(i + 1)
            when = _range(e.get("startDate"), e.get("endDate"))
            notes = [f"the {nth} company he joined"]
            if i == 0:
                notes.append("his first job, where his career started")
            if i == total - 1:
                notes.append(
                    "his current job and present employer"
                    if not e.get("endDate")
                    else "his most recent job"
                )
            elif i == total - 2:
                notes.append("the role immediately before his current one")
            lines.append(f"- {e['company']} — {e['role']} ({when}) — " + "; ".join(notes))

        joined_order = ", then ".join(e["company"] for e in chronological)

        b.add(
            "experience",
            "career-timeline",
            "Experience — Career timeline — every company he has worked at, in order",
            f"He has worked at {total} companies in total. Counting from the start of "
            f"his career, in the order he joined them: {joined_order}.\n"
            + "\n".join(lines)
            + f"\nSo his first company was {chronological[0]['company']} and his "
            f"latest is {chronological[-1]['company']}. When counting which "
            f"company is his first, second, third and so on, count forwards "
            f"from the start of his career, not backwards from today.",
            {
                "title": "Career timeline",
                "subtitle": f"{total} companies",
                "anchor": "experience",
            },
        )

    # --- projects ----------------------------------------------------------
    for item in resume.get("projects", []):
        sid = item["id"]
        header = f"Project — {item['name']} ({item.get('status', 'shipped')})"
        meta = {
            "title": item["name"],
            "subtitle": item.get("tagline"),
            "skills": item.get("skills", []),
            "anchor": f"project-{sid}",
        }

        b.add("project", sid, header, f"{item.get('tagline', '')}\n{item.get('summary', '')}", meta)

        if item.get("story"):
            b.add_prose("project", sid, f"{header} — context", item["story"], meta)

        highlights = item.get("highlights", [])
        for i in range(0, len(highlights), HIGHLIGHTS_PER_CHUNK):
            batch = highlights[i : i + HIGHLIGHTS_PER_CHUNK]
            b.add("project", sid, f"{header} — highlights", "\n".join(batch), meta)

    # --- skills: ONE CHUNK PER CATEGORY, not per skill ---------------------
    # A single skill is ~15 tokens, far below the useful minimum, and someone
    # asking "what databases does he know?" wants the category — not nine
    # near-identical chunks competing for the same slot.
    by_category: dict[str, list[dict[str, Any]]] = {}
    for skill in resume.get("skills", []):
        by_category.setdefault(skill.get("category", "other"), []).append(skill)

    for category, items in by_category.items():
        label = SECTION_LABELS.get(category, category)
        lines = []
        for skill in items:
            level = f" ({skill['level']})" if skill.get("level") else ""
            context = skill.get("context", "")
            lines.append(f"{skill['name']}{level}: {context}".strip())
        b.add(
            "skill",
            category,
            f"Skills — {label}",
            "\n".join(lines),
            {"title": label, "skills": [s["id"] for s in items], "anchor": "skills"},
        )

    # --- education ---------------------------------------------------------
    for item in resume.get("education", []):
        sid = item["id"]
        degree = f"{item['degree']} {item.get('field', '')}".strip()
        header = f"Education — {degree}, {item['institution']}"

        # Same reason as the standing line on roles: the chunk listed the
        # degree without ever using the words people search with. "What degree
        # does he have?", "Where did he study?" and "What is his academic
        # background?" all missed it, because "B.E. Computer Engineering,
        # Dr. D.Y. Patil Institute…" contains neither "degree" nor "study" nor
        # "university" — the embedding had nothing to latch onto, and the
        # Germany Master's FAQ (which does say "study") won instead.
        #
        # Note this also has to beat that FAQ on meaning, not just words: one
        # is a completed degree, the other a future plan.
        academic = (
            f"His degree is a {degree}, which he studied for at {item['institution']}. "
            f"This is his academic background and university education, "
            f"completed in {_month(item.get('endDate'))}. "
            f"It is a finished qualification, not a planned or ongoing course of study."
        )

        body = "\n".join(
            filter(
                None,
                [
                    academic,
                    _range(item.get("startDate"), item.get("endDate")),
                    item.get("grade"),
                    *item.get("highlights", []),
                ],
            )
        )
        b.add("education", sid, header, body, {"title": item["degree"], "anchor": "education"})

    # --- publications ------------------------------------------------------
    for item in resume.get("publications", []):
        sid = item["id"]
        header = f"Publication — {item['title']} ({item.get('venue', '')}, {item.get('date', '')})"
        meta = {"title": item["title"], "subtitle": item.get("venue"), "anchor": "education"}
        b.add("publication", sid, header, item.get("venue", ""), meta)
        if item.get("abstract"):
            b.add_prose("publication", sid, f"{header} — abstract", item["abstract"], meta)

    # --- awards ------------------------------------------------------------
    for item in resume.get("awards", []):
        sid = item["id"]
        issuer = item.get("issuer", "")
        header = f"Award — {item['title']}, {issuer} ({_month(item.get('date'))})"
        meta = {"title": item["title"], "anchor": "education"}
        b.add("award", sid, header, item.get("description", ""), meta)

    # --- certifications: one chunk listing all ----------------------------
    certifications = resume.get("certifications", [])
    if certifications:
        lines = [
            f"{c['name']} — {c['issuer']}, {_month(c.get('issuedAt'))}" for c in certifications
        ]
        b.add(
            "certification",
            "certifications",
            "Certifications",
            "\n".join(lines),
            {"title": "Certifications", "anchor": "education"},
        )

    # --- faq: the question AND each variant, all pointing at one answer ----
    # Embedding three phrasings of one question is the cheapest recall
    # improvement available: no model change, no reranker, just more surface
    # area on the question side.
    for item in resume.get("faq", []):
        sid = item["id"]
        meta = {
            "title": item["question"],
            "isCurated": True,
            "curatedAnswer": item["answer"],
            "tags": item.get("tags", []),
        }
        # QUESTION PLUS A ONE-LINE GIST. Both extremes were measured and both
        # are wrong; this is the middle, and the middle was chosen with
        # numbers rather than taste.
        #
        # Question + FULL answer (the original): for "who are you?" an exact
        # question match scored cosine 0.4376 and ranked 31st of 65, because
        # the question was ~4% of the embedded tokens and a 120-word answer
        # drowned it.
        #
        # Question ONLY (the fix for that): cosine 0.8963, rank 1 — and a new
        # failure that took a permutation probe set to see. A bare "Q: Have
        # you worked in banking?" is 30 characters of pure question-shape. It
        # is not ABOUT anything enough to be excluded from anything, so it
        # matched every question-shaped query regardless of topic: FAQ chunks
        # won rank 1 on 44% of questions and sat in the top 3 of 76%, pushing
        # out the passage that actually held the answer. Half the corpus had
        # become generic attractors.
        #
        # The gist restores just enough topical anchoring to keep an FAQ out
        # of results it has nothing to do with, while leaving the question the
        # dominant share of the tokens so exact matches still win their own
        # question. The answer in full still travels in curatedAnswer.
        # The middle was tried and measured, and it loses. Appending the first
        # ~100 characters of the answer scored:
        #
        #     gist chars   exact-FAQ   permutation probes
        #              0       8/8          78/85  (91.8%)
        #            100       7/8          80/85  (94.1%)
        #            160       7/8          79/85  (92.9%)
        #
        # Two extra probes for one broken FAQ — and the FAQ it broke was
        # "Who are you?", which went to the chatbot-architecture entry. That
        # is the most basic question a visitor asks and it has a hand-written
        # curated answer waiting for it. Losing it to gain two marginal
        # retrieval hits is the wrong side of the trade, so question-only
        # stays.
        #
        # What made question-only survivable is elsewhere: the per-source cap
        # in retrieval stops one FAQ owning the context, and _passage() in
        # generation now sends curatedAnswer to the model, so an FAQ winning
        # a slot contributes a real answer instead of a bare question.
        b.add("faq", sid, "", f"Q: {item['question']}", meta)
        for variant in item.get("variants", []):
            b.add("faq", sid, "", f"Q: {variant}", meta)

    # skill_names exists for callers that want display names; keep the
    # reference so linters do not strip it as unused in future edits.
    _ = skill_names

    return b.chunks
