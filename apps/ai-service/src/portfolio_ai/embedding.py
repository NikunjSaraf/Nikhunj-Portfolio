"""Embeddings, computed locally.

Running the model here rather than calling a paid API is what makes the
degradation strategy work at all. When the OpenAI budget is gone, retrieval
still functions — so the site falls back to showing the matching passages
instead of showing an error. An API-based embedder would take retrieval down
with generation and leave nothing to fall back to.

THE ASYMMETRIC PREFIX
---------------------
BAAI/bge-small-en-v1.5 was trained asymmetrically:

    passages (what you store)  -> NO prefix
    queries  (what a visitor types) -> "Represent this sentence for
                                       searching relevant passages: "

Get this wrong and NOTHING errors. Retrieval just gets quietly worse by a few
points of recall, in a way you will not notice without the eval harness. That
is why both paths go through this one module and why there is a test asserting
they differ.
"""

from __future__ import annotations

import logging
from functools import lru_cache
from typing import cast

from fastembed import SparseTextEmbedding, TextEmbedding

from portfolio_ai.config import get_settings

logger = logging.getLogger(__name__)

QUERY_PREFIX = "Represent this sentence for searching relevant passages: "

# BM25 via fastembed, so sparse vectors need no second service and no
# hand-rolled tokeniser. Qdrant computes IDF server-side (modifier: idf), so
# this only has to produce term weights.
SPARSE_MODEL = "Qdrant/bm25"


@lru_cache(maxsize=1)
def _dense() -> TextEmbedding:
    settings = get_settings()
    logger.info("loading dense model %s", settings.EMBEDDING_MODEL)
    return TextEmbedding(model_name=settings.EMBEDDING_MODEL, cache_dir=settings.HF_HOME)


@lru_cache(maxsize=1)
def _sparse() -> SparseTextEmbedding:
    logger.info("loading sparse model %s", SPARSE_MODEL)
    return SparseTextEmbedding(model_name=SPARSE_MODEL, cache_dir=get_settings().HF_HOME)


def embed_passages(texts: list[str]) -> list[list[float]]:
    """Embed stored content. NO prefix — see the module docstring."""
    return [vector.tolist() for vector in _dense().embed(texts)]


def embed_query(text: str) -> list[float]:
    """Embed a visitor's question. WITH the prefix, applied HERE.

    fastembed's query_embed does NOT add it. Its base implementation is:

        # This is model-specific, so that different models can have
        # specialized implementations
        yield from self.embed([query], **kwargs)

    and the ONNX text model bge-small uses never overrides it. Checked in the
    installed source, not assumed — calling query_embed produced a vector
    byte-identical to embed() for the same text, cosine similarity 1.0000.

    Relying on it would have cost a few points of recall with nothing raising
    an error anywhere. This is the exact failure docs/04-data-model.md calls
    "the embedding prefix trap".
    """
    # fastembed returns an untyped numpy array, so .tolist() is Any. The
    # cast records what it actually is rather than letting Any leak into
    # every caller.
    return cast(list[float], next(iter(_dense().embed([QUERY_PREFIX + text]))).tolist())


def sparse_passages(texts: list[str]) -> list[tuple[list[int], list[float]]]:
    """BM25 term weights for stored content, as (indices, values)."""
    return [(s.indices.tolist(), s.values.tolist()) for s in _sparse().embed(texts)]


def sparse_query(text: str) -> tuple[list[int], list[float]]:
    """BM25 term weights for a question.

    Here query_embed IS the right call: BM25 overrides it, dropping terms
    absent from the corpus vocabulary. That is correct for a query — a word
    nobody has written cannot match anything — and wrong for a passage, which
    is what defines the vocabulary in the first place.
    """
    sparse = next(iter(_sparse().query_embed(text)))
    return sparse.indices.tolist(), sparse.values.tolist()


def warm_up() -> None:
    """Load both models at startup rather than on the first visitor.

    Cold-loading inside a request adds seconds to exactly one unlucky
    person's answer, and it is the kind of latency that looks like a bug.
    """
    _dense()
    _sparse()
