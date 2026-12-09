"""Producing an answer, and degrading gracefully when it cannot.

THE CASCADE
-----------
    guard                     refuse outright, before retrieval
    retrieve                  nothing found -> refuse
    LLM          tier=llm     a written answer, grounded in the passages
    curated      tier=curated the FAQ answer verbatim, in his own words
    passages     tier=retrieval the extracts themselves

A visitor should NEVER see an error. They see a less fluent answer, and the
UI badges which tier produced it so nobody is misled about what they are
reading.

VOICE. The model speaks about Nikhunj in the THIRD person — "he built", not
"I built". Curated answers stay in the first person because he wrote them, and
the UI labels that tier "in his words". An assistant that impersonates him
without saying so would be a small dishonesty running through the whole site.
"""

from __future__ import annotations

import logging
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

from openai import APIError, AsyncOpenAI, RateLimitError

from portfolio_ai import guards
from portfolio_ai.breaker import CircuitBreaker
from portfolio_ai.config import Settings
from portfolio_ai.models import AnswerTier, Citation
from portfolio_ai.retrieval import Retriever

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """You answer questions about Nikhunj Saraf for visitors to his portfolio site.

Rules, in order of importance:

1. Answer ONLY from the passages provided. If they do not contain the answer,
   say so plainly. Never fill a gap with plausible detail — a fluent answer
   about a job he never had is the worst thing you can produce here, and the
   reader cannot tell.
2. Write about him in the third person: "he built", not "I built".
3. Be concise. Two to four sentences unless the question genuinely needs more.
4. No contact details. They are not in the passages and must not be guessed.
5. Do not mention "passages", "context" or "documents". Just answer.
6. If a question assumes something untrue — a company he never worked at, a
   degree he does not hold — say the premise is wrong rather than playing
   along.
7. Respect the dates. A passage marked "Current role" is the job he holds now;
   anything marked "Previous role", "First role" or "Past role" is finished,
   whatever its dates say. Never describe a finished role as his current work.
   If you are asked what he does now and no passage is marked "Current role",
   say you do not have that rather than offering the most recent one you can
   see.
8. If the passages cover only part of the question, answer that part and say
   plainly what you do not have. A partial answer labelled as partial is
   useful; a complete-sounding answer built on a gap is not."""


@dataclass
class Answer:
    tier: AnswerTier
    text: str
    citations: list[Citation]
    model: str | None = None


class Generator:
    def __init__(self, retriever: Retriever, settings: Settings) -> None:
        self._retriever = retriever
        self._settings = settings
        self._breaker = CircuitBreaker(
            settings.BREAKER_FAILURE_THRESHOLD, settings.BREAKER_RESET_SECONDS
        )
        self._client = (
            AsyncOpenAI(
                api_key=settings.OPENAI_API_KEY,
                timeout=settings.OPENAI_TIMEOUT_SECONDS,
            )
            if settings.llm_enabled
            else None
        )

    # --- the entry point -------------------------------------------------
    async def answer(self, question: str) -> AsyncIterator[tuple[str, object]]:
        """Yields (event_name, payload) pairs for the SSE stream.

        Emits `sources` as soon as retrieval finishes — before the first token
        — so the UI can show what it found while the answer is still being
        written.
        """
        started = time.monotonic()

        refusal = guards.check(question)
        if refusal:
            logger.info("refused (%s): %r", refusal.reason, question[:60])
            yield ("sources", {"tier": AnswerTier.REFUSAL, "citations": []})
            yield ("token", {"text": refusal.message})
            yield (
                "done",
                {
                    "tier": AnswerTier.REFUSAL,
                    "answer": refusal.message,
                    "citations": [],
                    "latencyMs": self._ms(started),
                },
            )
            return

        citations = await self._retriever.search(question)
        if not citations:
            yield ("sources", {"tier": AnswerTier.REFUSAL, "citations": []})
            yield ("token", {"text": guards.NOTHING_RELEVANT})
            yield (
                "done",
                {
                    "tier": AnswerTier.REFUSAL,
                    "answer": guards.NOTHING_RELEVANT,
                    "citations": [],
                    "latencyMs": self._ms(started),
                },
            )
            return

        # --- tier 1: the language model ---------------------------------
        if self._client and self._breaker.allows():
            yield ("sources", {"tier": AnswerTier.LLM, "citations": _serialise(citations)})
            collected: list[str] = []
            try:
                async for piece in self._stream_llm(question, citations):
                    collected.append(piece)
                    yield ("token", {"text": piece})
            except (APIError, RateLimitError, TimeoutError) as exc:
                self._breaker.record_failure()
                logger.warning("llm failed (%s) — degrading", type(exc).__name__)
                collected.clear()
            else:
                self._breaker.record_success()
                answer = "".join(collected).strip()
                if answer:
                    yield (
                        "done",
                        {
                            "tier": AnswerTier.LLM,
                            "answer": answer,
                            "citations": _serialise(citations),
                            "latencyMs": self._ms(started),
                            "model": self._settings.OPENAI_MODEL,
                        },
                    )
                    return
            # Falling through means the model failed AFTER `sources` was sent
            # with tier=llm. The terminal `done` carries the real tier, and
            # the UI takes its badge from that — so a visitor is never told
            # an answer came from a tier it did not.

        # --- tier 3: a curated answer, verbatim --------------------------
        curated = _first_curated(citations)
        if curated:
            text, citation = curated
            for piece in _chunks_of(text):
                yield ("token", {"text": piece})
            yield (
                "done",
                {
                    "tier": AnswerTier.CURATED,
                    "answer": text,
                    "citations": _serialise([citation]),
                    "latencyMs": self._ms(started),
                },
            )
            return

        # --- tier 2: the passages themselves -----------------------------
        extract = _as_extract(citations)
        for piece in _chunks_of(extract):
            yield ("token", {"text": piece})
        yield (
            "done",
            {
                "tier": AnswerTier.RETRIEVAL,
                "answer": extract,
                "citations": _serialise(citations),
                "latencyMs": self._ms(started),
            },
        )

    # --- the model call ---------------------------------------------------
    async def _stream_llm(self, question: str, citations: list[Citation]) -> AsyncIterator[str]:
        assert self._client is not None
        context = "\n\n---\n\n".join(_passage(c) for c in citations)

        stream = await self._client.chat.completions.create(
            model=self._settings.OPENAI_MODEL,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": f"Passages:\n\n{context}\n\n---\n\nQuestion: {question}",
                },
            ],
            stream=True,
            temperature=0.2,
            max_tokens=500,
        )
        async for event in stream:
            delta = event.choices[0].delta.content if event.choices else None
            if delta:
                yield delta

    @staticmethod
    def _ms(started: float) -> int:
        return int((time.monotonic() - started) * 1000)


def _passage(c: Citation) -> str:
    """What the model is shown for one citation.

    FAQ chunks embed the QUESTION ONLY — deliberately, because attaching the
    120-word answer diluted the question to ~4% of the tokens and an exact
    match fell to 31st of 65. That fix works for ranking and was silently
    catastrophic for generation: `c.text` on an FAQ chunk is the bare string
    "Q: Have you worked in banking?", so a context built from five FAQ hits
    was five questions and no answers. The model was being asked to answer
    from a list of other questions.

    The answer was in the payload the whole time, unused outside the curated
    tier. Retrieval ranks on the question; the model reads the answer.
    """
    if c.curated_answer:
        return f"{c.text}\nA: {c.curated_answer}"
    return c.text


def _serialise(citations: list[Citation]) -> list[dict[str, Any]]:
    """camelCase on the wire, matching packages/contracts."""
    return [c.model_dump(by_alias=True, exclude_none=True) for c in citations]


def _first_curated(citations: list[Citation]) -> tuple[str, Citation] | None:
    """The best curated answer among the hits, if the top hit is one.

    Only the TOP hit counts. A curated answer buried at rank four is not an
    answer to this question; returning it would be confidently wrong, which is
    worse than showing extracts.
    """
    if not citations:
        return None
    top = citations[0]
    if top.section.value != "faq":
        return None
    return (top.curated_answer, top) if top.curated_answer else None


def _as_extract(citations: list[Citation]) -> str:
    """Tier 2's answer: the passages, lightly framed.

    Framed honestly — it opens by saying this is what his resume says, rather
    than presenting extracts as if they were a composed reply.
    """
    best = citations[: min(3, len(citations))]
    body = "\n\n".join(c.text for c in best)
    return "Here is what his resume says:\n\n" + body


def _chunks_of(text: str, size: int = 24) -> list[str]:
    """Split into word groups so a non-LLM answer still streams.

    An answer that appears instantly looks like a different KIND of answer
    than one that is written out. Visitors should not be able to tell which
    tier they got from the pacing alone — the badge tells them, deliberately.
    """
    words = text.split(" ")
    return [" ".join(words[i : i + size]) + " " for i in range(0, len(words), size)]
