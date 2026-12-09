"""MongoDB: the system of record.

Every write here must satisfy the $jsonSchema validators in
infra/mongo/init/01-indexes.js, which run at validationLevel 'strict' with
validationAction 'error'. They use additionalProperties: false, so an extra or
misspelled field is REJECTED rather than stored — which is the point. A
malformed chunk fails at write time with a clear message instead of surfacing
later as an unexplained retrieval gap.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from pymongo import AsyncMongoClient, UpdateOne
from pymongo.asynchronous.database import AsyncDatabase

from portfolio_ai.config import Settings

logger = logging.getLogger(__name__)

# The ONLY keys chunks.metadata accepts. Anything else is rejected by the
# validator, so the chunker's metadata is filtered through this rather than
# passed straight on.
METADATA_KEYS = frozenset(
    {
        "title",
        "subtitle",
        "dateStart",
        "dateEnd",
        "skills",
        "tags",
        "url",
        "anchor",
        "isCurated",
        "curatedAnswer",
    }
)


def clean_metadata(raw: dict[str, Any]) -> dict[str, Any]:
    """Keep only what the validator allows, and drop nulls.

    `title` is required. A chunk without one would be rejected, so it gets a
    fallback rather than failing the whole run over a presentation detail.
    """
    cleaned = {k: v for k, v in raw.items() if k in METADATA_KEYS and v is not None}
    cleaned.setdefault("title", "Untitled")
    return cleaned


class MongoStore:
    def __init__(self, settings: Settings) -> None:
        # Generic over the document type. Spelling it out is what lets mypy
        # check every query and projection in this file.
        self._client: AsyncMongoClient[dict[str, Any]] = AsyncMongoClient(
            settings.MONGODB_URI, tz_aware=True
        )
        self._db: AsyncDatabase[dict[str, Any]] = self._client[settings.MONGO_DB]
        self._settings = settings

    async def close(self) -> None:
        await self._client.close()

    async def ping(self) -> bool:
        try:
            await self._db.command("ping")
            return True
        except Exception as exc:
            logger.warning("mongo ping failed: %s", exc)
            return False

    # --- chunks ----------------------------------------------------------
    async def existing_hashes(self) -> dict[str, str]:
        """chunkId -> contentHash for everything currently stored.

        This one query is what makes ingestion incremental: a chunk whose hash
        is unchanged is skipped entirely, so a typical resume edit re-embeds
        one or two chunks out of sixty-five instead of all of them.
        """
        cursor = self._db.chunks.find({}, {"chunkId": 1, "contentHash": 1, "_id": 0})
        return {doc["chunkId"]: doc["contentHash"] async for doc in cursor}

    async def upsert_chunks(self, documents: list[dict[str, Any]]) -> tuple[int, int]:
        """Upsert on chunkId. Returns (created, updated).

        chunkId is deterministic (ADR-0004), so the same content always lands
        on the same document. That is what makes re-running ingestion safe:
        it updates in place rather than duplicating.
        """
        if not documents:
            return (0, 0)

        operations = [
            UpdateOne(
                {"chunkId": doc["chunkId"]},
                {
                    "$set": doc,
                    # Only on insert, so the original ingestion date survives
                    # later edits to the same chunk.
                    "$setOnInsert": {"ingestedAt": datetime.now(UTC)},
                },
                upsert=True,
            )
            for doc in documents
        ]
        result = await self._db.chunks.bulk_write(operations, ordered=False)
        return (result.upserted_count, result.modified_count)

    async def all_chunks(self) -> list[dict[str, Any]]:
        """Everything, vectors included — the source for a Qdrant rebuild."""
        return [doc async for doc in self._db.chunks.find({}, {"_id": 0})]

    async def sweep_stale(self, run_id: str) -> list[str]:
        """Delete chunks not touched by this run, and say which.

        The predicate is "ingestRunId != this run". Every chunk the current
        content produces is written with this run's id, so anything still
        carrying an older one no longer exists in resume.json — a renamed
        item, a deleted role, a paragraph split differently.

        Returning the ids matters: Qdrant must delete exactly the same set,
        and deriving it twice risks the two stores disagreeing.
        """
        cursor = self._db.chunks.find({"ingestRunId": {"$ne": run_id}}, {"chunkId": 1, "_id": 0})
        stale = [doc["chunkId"] async for doc in cursor]
        if stale:
            await self._db.chunks.delete_many({"chunkId": {"$in": stale}})
        return stale

    async def count_chunks(self) -> int:
        return await self._db.chunks.count_documents({})

    async def touch_chunks(self, chunk_ids: list[str], run_id: str) -> None:
        """Stamp unchanged chunks with the current run id.

        Without this the stale sweep deletes everything that did not need
        re-embedding — which, after a one-word edit, is the entire corpus.
        """
        if not chunk_ids:
            return
        await self._db.chunks.update_many(
            {"chunkId": {"$in": chunk_ids}},
            {"$set": {"ingestRunId": run_id, "updatedAt": datetime.now(UTC)}},
        )

    # --- ingest_runs -------------------------------------------------------
    async def start_run(self, run: dict[str, Any]) -> None:
        await self._db.ingest_runs.insert_one(run)

    async def finish_run(self, run_id: str, update: dict[str, Any]) -> None:
        await self._db.ingest_runs.update_one({"runId": run_id}, {"$set": update})
