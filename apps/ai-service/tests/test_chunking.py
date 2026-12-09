"""Chunking is pure, so it is the cheapest part of the pipeline to pin down."""

from __future__ import annotations

import json
import pathlib
import re

import pytest

from portfolio_ai.chunking import (
    TARGET_TOKENS,
    Chunk,
    build_chunks,
    estimate_tokens,
    split_prose,
)

RESUME = json.loads((pathlib.Path(__file__).parents[3] / "data" / "resume.json").read_text())

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
PHONE = re.compile(r"\+?\d[\d\s().-]{7,}\d")


@pytest.fixture(scope="module")
def chunks() -> list[Chunk]:
    return build_chunks(RESUME)


def _digits(value: str) -> int:
    return len(re.sub(r"\D", "", value))


def test_no_contact_details_anywhere(chunks: list[Chunk]) -> None:
    """THE guarantee. profile.contact is never read, so nothing can leak."""
    corpus = "\n".join(c.text for c in chunks)
    assert EMAIL.findall(corpus) == []
    assert [p for p in PHONE.findall(corpus) if _digits(p) >= 8] == []


def test_the_leak_detector_actually_detects(chunks: list[Chunk]) -> None:
    """Without this, the test above passes just as well when it is broken.

    A guard that cannot fail is not a guard. Planting a contact detail must
    make the check above fail — if it does not, the regex is wrong and the
    real test has been green for the wrong reason.
    """
    poisoned = {**RESUME, "profile": {**RESUME["profile"]}}
    poisoned["profile"]["summary"] += " Reach me at leak@example.com or +91 98765 43210."
    corpus = "\n".join(c.text for c in build_chunks(poisoned))

    assert "leak@example.com" in EMAIL.findall(corpus)
    assert any(_digits(p) >= 8 for p in PHONE.findall(corpus))


def test_chunk_ids_are_unique_and_well_formed(chunks: list[Chunk]) -> None:
    """chunkId is the upsert key. A duplicate silently overwrites content."""
    ids = [c.chunk_id for c in chunks]
    assert len(ids) == len(set(ids))
    for c in chunks:
        assert c.chunk_id == f"{c.section}.{c.source_id}#{c.ordinal}"


def test_chunking_is_deterministic() -> None:
    """ADR-0004: the same content must always produce the same ids.

    Without this, every ingest run looks like a full delete-and-reinsert and
    the content-hash optimisation never skips anything.
    """
    assert [c.chunk_id for c in build_chunks(RESUME)] == [c.chunk_id for c in build_chunks(RESUME)]


def test_every_chunk_carries_its_header(chunks: list[Chunk]) -> None:
    """The header is what makes a mid-story passage self-describing."""
    for c in chunks:
        first_line = c.text.split("\n", 1)[0]
        assert first_line.strip(), c.chunk_id
        # Each section's header has a recognisable shape.
        if c.section == "experience":
            assert first_line.startswith("Experience — ")
        elif c.section == "faq":
            assert first_line.startswith("Q: ")


def test_nothing_wildly_over_target(chunks: list[Chunk]) -> None:
    """Over the model's window, the tail is silently truncated and lost."""
    assert max(c.token_count for c in chunks) <= TARGET_TOKENS


def test_prose_splitting_respects_the_budget() -> None:
    header = "About Someone — background"
    long_text = "\n\n".join("This is a sentence about engineering work. " * 20 for _ in range(6))
    pieces = split_prose(long_text, header)
    assert len(pieces) > 1
    for piece in pieces:
        assert estimate_tokens(piece) <= TARGET_TOKENS


def test_faq_variants_share_a_source_and_an_answer(chunks: list[Chunk]) -> None:
    """Variants are separate embeddings pointing at ONE curated answer."""
    faq = [c for c in chunks if c.section == "faq"]
    by_source: dict[str, set[str]] = {}
    for c in faq:
        by_source.setdefault(c.source_id, set()).add(c.metadata["curatedAnswer"])
    for source_id, answers in by_source.items():
        assert len(answers) == 1, f"{source_id} has {len(answers)} different answers"
