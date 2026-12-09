"""The wire contract, mirrored from packages/contracts/src/chat.ts.

These are the same shapes the browser and the gateway compile against. They
are duplicated here because Python cannot import TypeScript — which means they
can drift, and nothing would catch it. The eval harness and the gateway's
fake-ai fixture both exercise the real frames, so a mismatch shows up as a
failing test rather than a silently malformed stream.

If you change a field here, change chat.ts too.
"""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, Field


class AnswerTier(StrEnum):
    """Which tier produced an answer — the degradation strategy made visible.

    LLM        a written answer, grounded in retrieved chunks
    RETRIEVAL  the passages themselves, because the model was unavailable
    CURATED    a pre-written FAQ answer, the last resort before refusing
    REFUSAL    deliberately declined, or nothing relevant was found
    """

    LLM = "llm"
    RETRIEVAL = "retrieval"
    CURATED = "curated"
    REFUSAL = "refusal"


class ContentSection(StrEnum):
    """Mirrors chunks.section in Mongo. Singular, not the plural array name."""

    PROFILE = "profile"
    EXPERIENCE = "experience"
    PROJECT = "project"
    SKILL = "skill"
    EDUCATION = "education"
    PUBLICATION = "publication"
    AWARD = "award"
    CERTIFICATION = "certification"
    FAQ = "faq"


class Citation(BaseModel):
    chunk_id: str = Field(serialization_alias="chunkId")
    source_id: str = Field(serialization_alias="sourceId")
    section: ContentSection
    title: str
    subtitle: str | None = None
    anchor: str | None = None
    text: str
    score: float | None = None

    # Internal only. exclude=True keeps it out of every serialisation, so the
    # wire contract in packages/contracts stays exactly as defined — a
    # curated answer travels with its citation inside the service and never
    # appears as a Citation field the browser would have to know about.
    curated_answer: str | None = Field(default=None, exclude=True)

    model_config = {"populate_by_name": True}


class ChatRequest(BaseModel):
    message: str
    session_id: str = Field(alias="sessionId")

    model_config = {"populate_by_name": True}


# --- SSE event names. Must match ChatEvent in chat.ts. ----------------------
class ChatEvent(StrEnum):
    SOURCES = "sources"
    TOKEN = "token"
    DONE = "done"
    ERROR = "error"


class SourcesEvent(BaseModel):
    tier: AnswerTier
    citations: list[Citation]


class TokenEvent(BaseModel):
    text: str


class DoneEvent(BaseModel):
    tier: AnswerTier
    answer: str
    citations: list[Citation]
    latency_ms: int = Field(serialization_alias="latencyMs")
    model: str | None = None

    model_config = {"populate_by_name": True}


class ErrorEvent(BaseModel):
    """`message` is rendered directly by the browser. Never put internals in it."""

    message: str
    code: str | None = None
