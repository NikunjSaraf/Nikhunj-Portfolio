"""Finding the passages that answer a question.

Hybrid: dense (meaning) and sparse (exact words) searched together and fused
server-side by Qdrant in one round trip.

WHY BOTH. Dense embeddings understand that "what databases does he know" and
"Skills — Databases" are about the same thing, even with no shared words. They
are also bad at rare tokens: "Masav" appears exactly once in this corpus, and
a dense model that never saw the word in training has no useful vector for it.
BM25 does, because it is counting words. Each covers the other's blind spot,
and the eval set has a question for exactly this case.
"""

from __future__ import annotations

import logging
from typing import Any

from qdrant_client import models

from portfolio_ai.config import Settings
from portfolio_ai.embedding import embed_query, sparse_query
from portfolio_ai.models import Citation, ContentSection
from portfolio_ai.stores.qdrant import QdrantStore

logger = logging.getLogger(__name__)


def _to_citation(point: models.ScoredPoint) -> Citation:
    payload = point.payload or {}
    return Citation(
        chunk_id=payload.get("chunkId", ""),
        source_id=payload.get("sourceId", ""),
        section=ContentSection(payload.get("section", "profile")),
        title=payload.get("title", ""),
        subtitle=payload.get("subtitle"),
        anchor=payload.get("anchor"),
        text=payload.get("text", ""),
        score=round(point.score, 4) if point.score is not None else None,
        curated_answer=payload.get("curatedAnswer"),
    )


def _diversify(
    points: list[models.ScoredPoint], limit: int, max_per_source: int
) -> list[models.ScoredPoint]:
    """Keep the ranking, but stop one source owning the whole context.

    THE PROBLEM THIS SOLVES. An FAQ entry is embedded once per phrasing
    variant, so "What fintech experience do you have?" and its three variants
    are four separate chunks that all score highly on the same question. Top-5
    would come back as four slices of one FAQ plus one real passage, and the
    model then answers from a context that says almost nothing. Measured on
    the probe set, this was the single biggest cause of wrong answers: the
    right passage existed and was pushed off the list by duplicates of one
    neighbour.

    Two passes rather than a hard filter, because a hard cap can return fewer
    than `limit` results on a corpus where one source genuinely dominates. The
    second pass refills from what the cap rejected, worst case restoring the
    original behaviour instead of starving the model.
    """
    by_source: dict[str, int] = {}
    chosen: list[models.ScoredPoint] = []
    overflow: list[models.ScoredPoint] = []

    for p in points:
        source = str((p.payload or {}).get("sourceId", p.id))
        if by_source.get(source, 0) < max_per_source:
            by_source[source] = by_source.get(source, 0) + 1
            chosen.append(p)
        else:
            overflow.append(p)
        if len(chosen) == limit:
            return chosen

    return (chosen + overflow)[:limit]


class Retriever:
    def __init__(self, qdrant: QdrantStore, settings: Settings) -> None:
        self._qdrant = qdrant
        self._settings = settings

    async def search(self, question: str, limit: int | None = None) -> list[Citation]:
        """Top passages for a question, best first."""
        want = limit or self._settings.RETRIEVAL_TOP_K

        dense = embed_query(question)
        sparse = sparse_query(question)

        # Over-fetch, then thin out below. One source can produce many chunks
        # (an FAQ and all its phrasing variants, a long role split into
        # several), and without the extra headroom the diversity pass has
        # nothing left to promote after it drops the duplicates.
        points = await self._qdrant.search(
            dense=dense,
            sparse=sparse,
            limit=max(want * 4, want + 12),
            candidates=self._settings.RETRIEVAL_CANDIDATES,
        )

        # RRF scores are a rank-fusion artefact, not a similarity: they are
        # small and their absolute value means little. The floor defaults to 0
        # for that reason — it exists for the degenerate cases ("???", "a"),
        # where nothing should come back at all, not for ranking.
        floor = self._settings.RETRIEVAL_MIN_SCORE
        kept = [p for p in points if p.score is None or p.score >= floor]

        diverse = _diversify(kept, want, self._settings.RETRIEVAL_MAX_PER_SOURCE)

        logger.debug(
            "retrieved %d -> %d (%d after floor) for %r",
            len(points),
            len(diverse),
            len(kept),
            question[:60],
        )
        return [_to_citation(p) for p in diverse]

    async def curated(self, question: str, limit: int = 1) -> list[Citation]:
        """Search ONLY curated FAQ answers — tier 3.

        Note this is the same retrieval path with a filter, not a separate
        lookup table. Curated answers are embedded alongside everything else
        (and their phrasing variants too), so the question that reaches them
        does not have to match a key exactly.

        The filter is passed to the store, which attaches it INSIDE each
        prefetch. Applied to the outer query it would filter already-fused
        results and quietly return fewer than asked for.
        """
        points = await self._qdrant.search(
            dense=embed_query(question),
            sparse=sparse_query(question),
            limit=limit,
            candidates=self._settings.RETRIEVAL_CANDIDATES,
            query_filter=models.Filter(
                must=[models.FieldCondition(key="isCurated", match=models.MatchValue(value=True))]
            ),
        )
        return [_to_citation(p) for p in points]

    @staticmethod
    def curated_answer(point_payload: dict[str, Any]) -> str | None:
        return point_payload.get("curatedAnswer")


async def curated_answer_for(
    qdrant: QdrantStore, settings: Settings, question: str
) -> tuple[str, Citation] | None:
    """The best curated answer for a question, if one is a close enough match.

    Returns the answer text and its citation, or None. Used by the generation
    layer as the last step before refusing.
    """
    points = await qdrant.search(
        dense=embed_query(question),
        sparse=sparse_query(question),
        limit=1,
        candidates=settings.RETRIEVAL_CANDIDATES,
        query_filter=models.Filter(
            must=[models.FieldCondition(key="isCurated", match=models.MatchValue(value=True))]
        ),
    )
    if not points:
        return None

    payload = points[0].payload or {}
    answer = payload.get("curatedAnswer")
    if not answer:
        return None
    return answer, _to_citation(points[0])
