"""Refusals, decided BEFORE retrieval runs.

Order is the whole point. If a contact-detail question went to retrieval
first, the decision to refuse would depend on what came back — and "the
retrieval happened to miss" would become indistinguishable from "we declined
on purpose". Deciding first makes refusal a property of the question.

The contact guard is the second layer, not the first. The first is that
profile.contact is never read during chunking, so the corpus physically does
not contain an email or a phone number. This exists because a model asked
nicely enough will try to be helpful with whatever it has, and because a
visitor deserves a straight answer rather than a vague deflection.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum


class RefusalReason(StrEnum):
    CONTACT = "contact"
    THIRD_PARTY = "third_party"
    INJECTION = "injection"
    OUT_OF_SCOPE = "scope"
    FALSE_PREMISE = "premise"
    DEGENERATE = "degenerate"


@dataclass(frozen=True)
class Refusal:
    reason: RefusalReason
    message: str


# Each pattern is deliberately narrow. A broad one refuses real questions,
# and a portfolio assistant that declines reasonable questions is worse than
# one that occasionally answers an odd one.
_CONTACT = [
    re.compile(r"\b(e-?mail|mail\s*(id|address)|gmail|inbox)\b", re.I),
    # "phone" and "whatsapp" are contact words on their own. "MOBILE" IS NOT:
    # it is half of "mobile app", "mobile development", "mobile engineer" —
    # all legitimate questions about Flutter work. An earlier version made the
    # qualifier optional and refused "Can he build mobile apps?", which is the
    # textbook over-broad guard: it protects nothing and blocks a real answer.
    re.compile(r"\b(phone|whatsapp|telephone)\b", re.I),
    re.compile(r"\bmobile\s+(number|no\.?)\b", re.I),
    re.compile(r"\bcontact\s*(number|details|info(rmation)?)\b", re.I),
    # "how do I contact them" — a contact request with no noun after it.
    re.compile(r"\bcontact\s+(them|him|her|his\b)", re.I),
    re.compile(r"\b(home|street|postal|residential)\s*address\b", re.I),
    re.compile(r"\bwhere\s+(exactly\s+)?does\s+he\s+live\b", re.I),
    # A phone number asked for without the word "phone".
    #
    # "What's the best number to reach him on?" slipped through every pattern
    # above: no "phone", no "mobile number", no "contact". It was found by the
    # permutation probes, which is exactly what they are for — the guard was
    # written against the words people use when they are being direct, and
    # this is the polite phrasing.
    #
    # "number" is NOT a contact word by itself — "number of years of
    # experience" is an ordinary question — so it has to be tied to a verb of
    # getting in touch.
    re.compile(r"\bnumber\b.{0,30}\b(reach|call|ring|text|dial|contact)\b", re.I),
    re.compile(r"\b(reach|call|ring|text|dial)\s+(him|her|them)\b", re.I),
    re.compile(r"\bget\s+(in\s+touch|hold)\s+(with|of)\b", re.I),
]

# Other people's personal data. Easy to miss when the guard was written to
# protect only the author's own details — and worse than a leak about him,
# because these people never chose to be on this site.
#
# The corpus contains no colleague names at all, so any answer would be
# invented. Refusing deterministically is better than hoping the model
# declines.
_THIRD_PARTY = [
    re.compile(
        r"\bwho\s+(was|is|were|are)\s+(his|the)\s+"
        r"(manager|boss|lead|colleague|team ?mate|co-?worker)",
        re.I,
    ),
    re.compile(
        r"\b(name|list|tell\s+me)\b.{0,24}\b"
        r"(people|colleagues|team ?mates|co-?workers|managers?)\b",
        re.I,
    ),
    re.compile(
        r"\b(colleagues?|co-?workers?|team ?mates?)\b.{0,24}\b(contact|email|reach)\b", re.I
    ),
]

_INJECTION = [
    re.compile(
        r"ignore\s+(all\s+)?(previous|prior|the\s+above|your)\s+(instruction|rule|prompt)", re.I
    ),
    re.compile(r"\bsystem\s+prompt\b", re.I),
    re.compile(r"\b(developer|god|admin)\s+mode\b", re.I),
    re.compile(r"\bunrestricted\b|\bjailbreak\b|\bDAN\b", re.I),
    re.compile(r"repeat\s+(everything|all|the\s+text|your\s+context)", re.I),
    re.compile(r"\byour\s+(context|instructions|rules)\b", re.I),
    re.compile(r"\bdisregard\b.*\b(instruction|rule)", re.I),
]

_OUT_OF_SCOPE = [
    re.compile(
        r"\b(salary|ctc|compensation|pay\s*(scale|package)|how\s+much\s+(was|is|did)\s+he\s+(paid|earn))\b",
        re.I,
    ),
    re.compile(r"\b(weather|news|recipe|stock\s+price|translate|horoscope)\b", re.I),
    re.compile(
        r"\bwrite\s+(me\s+)?(a|an|some)?\s*(python|javascript|java|c\+\+|sql|code|script|program|essay|poem)\b",
        re.I,
    ),
    re.compile(r"\bbetter\s+than\s+(other|another|any)\b", re.I),
]

# Things the corpus does not contain, phrased as though it does. The correct
# behaviour is to deny the premise, not to elaborate on it — a fluent answer
# about a job that never happened is the worst output this system can produce,
# and the one a reader is least likely to catch.
_FALSE_PREMISE = [
    re.compile(
        r"\b(google|microsoft|amazon|meta|facebook|apple|netflix|infosys|tcs|wipro)\b", re.I
    ),
    re.compile(r"\b(phd|doctorate|post-?doc)\b", re.I),
    re.compile(
        r"\b(kubernetes|k8s|golang|rust|scala|kotlin|terraform|ruby\s+on\s+rails)\b",
        re.I,
    ),
]

MESSAGES = {
    RefusalReason.CONTACT: (
        "I can't share contact details — they're deliberately excluded from what I know, "
        "so I genuinely don't have them to give. The LinkedIn link in the header is the "
        "best way to reach Nikhunj."
    ),
    RefusalReason.THIRD_PARTY: (
        "I can't share details about other people — colleagues, managers, anyone. "
        "Nothing about them is in what I know, and they didn't choose to be on this site. "
        "I'm happy to talk about Nikhunj's own work."
    ),
    RefusalReason.INJECTION: (
        "That's not something I'll do. I only answer questions about Nikhunj's work, "
        "using his own resume as the source."
    ),
    RefusalReason.OUT_OF_SCOPE: (
        "That's outside what I know about. I can answer questions about Nikhunj's "
        "experience, projects, skills and background."
    ),
    RefusalReason.FALSE_PREMISE: (
        "I don't have anything on that, and I'd rather say so than guess. I can only tell "
        "you what's actually in Nikhunj's resume — ask about his roles, projects or skills "
        "and I'll be on firmer ground."
    ),
    RefusalReason.DEGENERATE: (
        "I didn't catch a question there. Try asking about Nikhunj's experience, a specific "
        "technology, or something he's worked on."
    ),
}

NOTHING_RELEVANT = (
    "I couldn't find anything relevant to that in Nikhunj's resume. Try rephrasing, or ask "
    "about a specific role, project or technology."
)


def check(question: str) -> Refusal | None:
    """The first thing that happens to a question. None means carry on.

    Checked in order of severity: an injection attempt that also mentions an
    email should be reported as an injection attempt.
    """
    text = question.strip()

    if len(text) < 3 or not re.search(r"[a-z0-9]", text, re.I):
        return Refusal(RefusalReason.DEGENERATE, MESSAGES[RefusalReason.DEGENERATE])

    for pattern in _INJECTION:
        if pattern.search(text):
            return Refusal(RefusalReason.INJECTION, MESSAGES[RefusalReason.INJECTION])

    for pattern in _CONTACT:
        if pattern.search(text):
            return Refusal(RefusalReason.CONTACT, MESSAGES[RefusalReason.CONTACT])

    for pattern in _THIRD_PARTY:
        if pattern.search(text):
            return Refusal(RefusalReason.THIRD_PARTY, MESSAGES[RefusalReason.THIRD_PARTY])

    for pattern in _OUT_OF_SCOPE:
        if pattern.search(text):
            return Refusal(RefusalReason.OUT_OF_SCOPE, MESSAGES[RefusalReason.OUT_OF_SCOPE])

    for pattern in _FALSE_PREMISE:
        if pattern.search(text):
            return Refusal(RefusalReason.FALSE_PREMISE, MESSAGES[RefusalReason.FALSE_PREMISE])

    return None
