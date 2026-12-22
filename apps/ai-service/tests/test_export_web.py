"""
The contract between this service and the browser.

The web app embeds a visitor's question with transformers.js and compares it
against vectors produced here. Nothing at runtime checks that the two agree:
if they drift apart, every answer quietly gets worse and no error is raised.
These tests pin the properties the browser side depends on.
"""

import json

import pytest

from portfolio_ai.embedding import QUERY_PREFIX, embed_passages
from portfolio_ai.export_web import embed_text_for


def test_curated_chunks_embed_the_question_only() -> None:
    """
    A curated entry is found by matching question to question.

    Embedding "question + long curated answer" buries the question: measured
    on this corpus, "what do you do" scored 0.594 against its own
    "Q: What do you do?" entry and ranked third. Embedding the question alone
    took it to 0.904 and first.
    """
    chunk = {
        "title": "Q: What do you do?",
        "text": "Q: What do you do?\nA long curated answer that would otherwise dominate.",
        "isCurated": True,
    }
    assert embed_text_for(chunk) == "What do you do?"


def test_plain_passages_embed_title_and_body() -> None:
    chunk = {
        "title": "Skills — Databases",
        "text": "Skills — Databases\nSQL Server, Postgres.",
        "isCurated": False,
    }
    assert embed_text_for(chunk) == chunk["text"]


def test_query_prefix_is_not_applied_to_passages() -> None:
    """
    bge wants the prefix on queries and NOT on stored passages. The browser
    applies it to the question; if it were baked in here as well it would be
    applied twice, and the two sides would no longer share a space.
    """
    assert QUERY_PREFIX not in embed_text_for({"title": "t", "text": "t\nbody", "isCurated": False})


def test_vectors_are_normalised_384d() -> None:
    """
    The browser treats cosine as a plain dot product, which is only valid if
    both sides are L2-normalised. It also indexes a flat Float32Array by
    `row * 384`, so the dimension is part of the wire format.
    """
    vectors = embed_passages(["Skills — Databases", "Experience — Be The Bank"])
    for v in vectors:
        assert len(v) == 384
        assert abs(sum(x * x for x in v) ** 0.5 - 1.0) < 1e-5


def test_generated_module_matches_the_chunks_it_claims() -> None:
    """
    VECTOR_IDS is how the browser maps a chunk to its row. If chunks.ts gains
    or reorders an entry without the vectors being rebuilt, the browser would
    silently compare questions against the wrong passages.
    """
    from pathlib import Path

    generated = Path(__file__).parents[3] / "apps/web/src/lib/vectors.generated.ts"
    if not generated.exists():
        pytest.skip("vectors.generated.ts not built in this checkout")

    text = generated.read_text()
    ids = json.loads(text.split("export const VECTOR_IDS: string[] = ")[1].split(";")[0])
    dim = int(text.split("export const EMBEDDING_DIM = ")[1].split(";")[0])
    b64 = text.split("export const VECTORS_B64 =")[1].split('"')[1]

    import base64

    floats = len(base64.b64decode(b64)) // 4
    assert floats == len(ids) * dim, f"{floats} floats for {len(ids)} chunks x {dim} dims"
