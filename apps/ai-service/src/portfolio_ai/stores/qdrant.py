"""Qdrant: the derived retrieval index.

Holds nothing Mongo does not already have, so it can be dropped and rebuilt
with zero embedding calls (ADR-0005).

TWO CONSTRAINTS FOUND BY TESTING, NOT BY READING DOCS
-----------------------------------------------------
1. Point ids must be uint64 or UUID. An arbitrary string is rejected with a
   400. chunkId is a readable string, so the id is uuid5(NAMESPACE_URL,
   chunkId) — a pure function of the chunk id, which keeps ADR-0004's
   determinism — and the readable chunkId is carried in the payload and
   indexed so it is still queryable.

2. A filter inside a hybrid query must go INSIDE each prefetch, not on the
   outer query. On the outer query it filters the already-fused results,
   which silently returns fewer than top_k. See `search`.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from qdrant_client import AsyncQdrantClient, models

from portfolio_ai.config import Settings

logger = logging.getLogger(__name__)

DENSE_VECTOR = "dense"
SPARSE_VECTOR = "lexical"


def point_id(chunk_id: str) -> str:
    """'experience.be-the-bank#0' -> a stable UUID.

    Deterministic, so re-ingesting the same chunk overwrites its point rather
    than adding a second one.
    """
    return str(uuid.uuid5(uuid.NAMESPACE_URL, chunk_id))


class QdrantStore:
    def __init__(self, settings: Settings) -> None:
        self._client = AsyncQdrantClient(
            url=settings.QDRANT_URL,
            api_key=settings.QDRANT_API_KEY or None,
            timeout=30,
        )
        self._collection = settings.QDRANT_COLLECTION
        self._settings = settings

    async def close(self) -> None:
        await self._client.close()

    async def ping(self) -> bool:
        try:
            await self._client.get_collection(self._collection)
            return True
        except Exception as exc:
            logger.warning("qdrant unreachable or collection missing: %s", exc)
            return False

    async def count(self) -> int:
        result = await self._client.count(self._collection, exact=True)
        return result.count

    async def upsert(self, points: list[models.PointStruct]) -> None:
        if points:
            await self._client.upsert(self._collection, points=points, wait=True)

    async def delete_chunks(self, chunk_ids: list[str]) -> None:
        """Delete by the SAME ids Mongo deleted, not by re-deriving the set.

        Deriving "what is stale" independently in each store is how two stores
        drift: one query runs a second later, the content changed in between,
        and now they disagree with nothing to show for it.
        """
        if not chunk_ids:
            return
        await self._client.delete(
            self._collection,
            points_selector=models.PointIdsList(points=[point_id(c) for c in chunk_ids]),
            wait=True,
        )

    async def search(
        self,
        dense: list[float],
        sparse: tuple[list[int], list[float]],
        limit: int,
        candidates: int,
        query_filter: models.Filter | None = None,
    ) -> list[models.ScoredPoint]:
        """Hybrid dense + sparse retrieval, fused server-side, in ONE round trip.

        `prefetch` runs both searches; `FusionQuery(rrf)` reciprocal-rank-fuses
        them. Doing this server-side is the main reason for choosing Qdrant
        (ADR-0005): the alternative was two concurrent queries and a
        hand-written RRF implementation with its own tests.

        NOTE WHERE THE FILTER GOES. It is attached to each prefetch, not to
        the outer query. Outside, it would filter what fusion already returned
        — so asking for 5 curated chunks could return 2, with nothing
        indicating why.
        """
        indices, values = sparse

        prefetch = [
            models.Prefetch(
                query=dense,
                using=DENSE_VECTOR,
                limit=candidates,
                filter=query_filter,
            )
        ]

        # A question made entirely of stopwords — "who are you?", "what do you
        # do" — produces ZERO BM25 terms, because BM25 drops words the corpus
        # vocabulary does not contain.
        #
        # Fusing a populated list with an empty one does not degrade
        # gracefully: it collapsed the result set to a single hit when five
        # were asked for, with nothing to indicate why. Those are among the
        # most common opening questions on the site, so this is not an edge
        # case.
        #
        # With no terms there is nothing for the lexical half to contribute,
        # so the honest query is dense-only.
        if indices:
            prefetch.append(
                models.Prefetch(
                    query=models.SparseVector(indices=indices, values=values),
                    using=SPARSE_VECTOR,
                    limit=candidates,
                    filter=query_filter,
                )
            )

        response = await self._client.query_points(
            self._collection,
            prefetch=prefetch,
            query=models.FusionQuery(fusion=models.Fusion.RRF),
            limit=limit,
            with_payload=True,
        )
        return response.points


def to_point(doc: dict[str, Any], sparse: tuple[list[int], list[float]]) -> models.PointStruct:
    """A Mongo chunk document -> a Qdrant point.

    The payload is deliberately a SUBSET: what retrieval filters on and what a
    citation needs to render. The embedding is not repeated — Mongo already
    has it, and duplicating a 384-float vector in both stores doubles the
    storage to no benefit.
    """
    metadata = doc.get("metadata", {})
    indices, values = sparse
    return models.PointStruct(
        id=point_id(doc["chunkId"]),
        vector={
            DENSE_VECTOR: doc["embedding"],
            SPARSE_VECTOR: models.SparseVector(indices=indices, values=values),
        },
        payload={
            "chunkId": doc["chunkId"],
            "sourceId": doc["sourceId"],
            "section": doc["section"],
            "ordinal": doc["ordinal"],
            "text": doc["text"],
            "title": metadata.get("title", ""),
            "subtitle": metadata.get("subtitle"),
            "anchor": metadata.get("anchor"),
            "skills": metadata.get("skills", []),
            "tags": metadata.get("tags", []),
            "isCurated": bool(metadata.get("isCurated", False)),
            "curatedAnswer": metadata.get("curatedAnswer"),
            "ingestRunId": doc["ingestRunId"],
        },
    )
