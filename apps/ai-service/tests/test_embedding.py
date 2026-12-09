"""The asymmetric prefix, pinned.

This is the single highest-value test in the service. Getting the prefix wrong
raises no error anywhere — it costs a few points of recall, silently, and the
only way to notice is the eval harness telling you quality dropped for no
visible reason.

It was wrong when first written: fastembed's query_embed does not apply the
bge prefix, despite the name. These tests exist so that cannot come back.
"""

from __future__ import annotations

import numpy as np
import pytest

from portfolio_ai.embedding import (
    QUERY_PREFIX,
    embed_passages,
    embed_query,
    sparse_passages,
    sparse_query,
)


def _cosine(a: list[float], b: list[float]) -> float:
    va, vb = np.array(a), np.array(b)
    return float(va @ vb / (np.linalg.norm(va) * np.linalg.norm(vb)))


@pytest.fixture(scope="module")
def text() -> str:
    return "what databases does he know?"


def test_query_and_passage_embeddings_differ(text: str) -> None:
    """If these are equal, the prefix is not being applied."""
    passage = embed_passages([text])[0]
    query = embed_query(text)
    assert not np.allclose(passage, query), (
        "query and passage embeddings are identical — the bge prefix is missing. "
        "fastembed's query_embed does NOT add it; embed_query must."
    )


def test_query_embedding_equals_manually_prefixed_passage(text: str) -> None:
    """Pins exactly WHICH prefix, not merely that one exists."""
    manual = embed_passages([QUERY_PREFIX + text])[0]
    assert np.allclose(manual, embed_query(text))


def test_prefix_is_the_documented_one() -> None:
    """bge-small was trained on this exact string. A paraphrase is not it."""
    assert QUERY_PREFIX == "Represent this sentence for searching relevant passages: "


def test_dimensions_match_the_collection(text: str) -> None:
    """Qdrant's collection is fixed at 384. A mismatch is rejected at insert."""
    assert len(embed_passages([text])[0]) == 384
    assert len(embed_query(text)) == 384


def test_related_text_scores_above_unrelated(text: str) -> None:
    """A floor-level sanity check that the model is doing anything at all."""
    query = embed_query(text)
    related = embed_passages(["Skills — Databases: SQL Server, PostgreSQL, MongoDB"])[0]
    unrelated = embed_passages(["The weather in Tokyo tomorrow is expected to be mild."])[0]
    assert _cosine(query, related) > _cosine(query, unrelated)


def test_sparse_vectors_are_produced(text: str) -> None:
    indices, values = sparse_query(text)
    assert len(indices) == len(values) > 0

    passage = sparse_passages(["SQL Server, PostgreSQL, MySQL, MongoDB, Qdrant"])[0]
    assert len(passage[0]) == len(passage[1]) > 0
