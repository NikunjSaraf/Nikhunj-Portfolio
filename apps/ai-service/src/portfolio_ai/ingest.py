"""Ingestion: data/resume.json -> Mongo -> Qdrant.

The lifecycle in docs/04-data-model.md §5, in order:

  1. read resume.json          3. chunk              5. embed ONLY the changed
  2. hash the file             4. hash each chunk    6. write Mongo, then Qdrant
  7. sweep stale from BOTH stores by the same ids
  8. record the run in ingest_runs

Two modes:

  ingest                 the full pipeline above
  ingest --from-mongo    rebuild Qdrant from Mongo, ZERO embedding calls

The second exists because Qdrant is a derived index (ADR-0005). Losing its
volume should be a two-minute rebuild, not an incident — and because it never
calls the embedding model, it cannot produce vectors that disagree with the
ones Mongo holds.

ORDER MATTERS: Mongo first, then Qdrant. Mongo is the system of record, so if
the process dies between them, the truth is already safe and Qdrant can be
rebuilt from it. The reverse would leave an index referencing content that was
never stored.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import subprocess
import time
import uuid
from datetime import UTC, datetime
from typing import Any

from portfolio_ai.chunking import Chunk, build_chunks
from portfolio_ai.config import REPO_ROOT, Settings, get_settings
from portfolio_ai.embedding import embed_passages, sparse_passages
from portfolio_ai.stores.mongo import MongoStore, clean_metadata
from portfolio_ai.stores.qdrant import QdrantStore, to_point

logger = logging.getLogger("portfolio_ai.ingest")

RESUME_PATH = REPO_ROOT / "data" / "resume.json"

# Qdrant rejects oversized requests; 64 points of 384 floats is comfortable.
BATCH = 64


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _git_sha() -> str | None:
    """Which commit produced this index. Best-effort — absent outside a repo."""
    try:
        return subprocess.run(
            ["git", "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
            cwd=REPO_ROOT,
        ).stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None


def _chunk_document(
    chunk: Chunk,
    embedding: list[float],
    settings: Settings,
    resume_version: int,
    run_id: str,
) -> dict[str, Any]:
    """Build a document the Mongo validator will accept.

    Every field name here is checked against infra/mongo/init/01-indexes.js.
    The validator uses additionalProperties: false, so one typo is a rejected
    write rather than a silently stored oddity.
    """
    return {
        "chunkId": chunk.chunk_id,
        "sourceId": chunk.source_id,
        "section": chunk.section,
        "ordinal": chunk.ordinal,
        "text": chunk.text,
        "tokenCount": chunk.token_count,
        "embedding": embedding,
        "embeddingModel": settings.EMBEDDING_MODEL,
        "embeddingDim": settings.EMBEDDING_DIMENSIONS,
        "contentHash": _sha256(chunk.text),
        "metadata": clean_metadata(chunk.metadata),
        "resumeVersion": resume_version,
        "ingestRunId": run_id,
        "updatedAt": datetime.now(UTC),
    }


async def run_ingest(from_mongo: bool = False) -> int:
    settings = get_settings()
    mongo = MongoStore(settings)
    qdrant = QdrantStore(settings)
    started = time.time()

    try:
        if not await mongo.ping():
            logger.error("MongoDB unreachable — is the stack up? (make up)")
            return 1
        if not await qdrant.ping():
            logger.error("Qdrant unreachable or collection missing — provision it: make schema")
            return 1

        if from_mongo:
            return await _rebuild_from_mongo(mongo, qdrant)

        return await _full_ingest(mongo, qdrant, settings, started)
    finally:
        await mongo.close()
        await qdrant.close()


async def _rebuild_from_mongo(mongo: MongoStore, qdrant: QdrantStore) -> int:
    """Repopulate Qdrant from Mongo. No embedding model is loaded at all.

    The sparse side IS recomputed, because BM25 term weights are not stored —
    they are cheap, deterministic, and derived from text Mongo already holds,
    so recomputing them cannot disagree with anything.
    """
    documents = await mongo.all_chunks()
    if not documents:
        logger.error("Mongo holds no chunks — nothing to rebuild from. Run a full ingest.")
        return 1

    logger.info("rebuilding %d points from Mongo (no embedding calls)", len(documents))

    for start in range(0, len(documents), BATCH):
        batch = documents[start : start + BATCH]
        sparse = sparse_passages([d["text"] for d in batch])
        await qdrant.upsert([to_point(d, s) for d, s in zip(batch, sparse, strict=True)])
        logger.info("  %d/%d", min(start + BATCH, len(documents)), len(documents))

    logger.info("✓ %d points indexed", await qdrant.count())
    return 0


async def _full_ingest(
    mongo: MongoStore, qdrant: QdrantStore, settings: Settings, started: float
) -> int:
    run_id = str(uuid.uuid4())
    raw = RESUME_PATH.read_text()
    resume = json.loads(raw)
    resume_version = int(resume.get("version", 1))

    await mongo.start_run(
        {
            "runId": run_id,
            "startedAt": datetime.now(UTC),
            "status": "running",
            "trigger": "manual",
            "resumeVersion": resume_version,
            "resumeHash": _sha256(raw),
            "gitSha": _git_sha(),
            "embeddingModel": settings.EMBEDDING_MODEL,
            "embeddingDim": settings.EMBEDDING_DIMENSIONS,
        }
    )

    try:
        chunks = build_chunks(resume)
        logger.info("%d chunks from resume.json v%d", len(chunks), resume_version)

        # --- the incremental step -----------------------------------------
        # Hash equal => the text is byte-identical => its vector is still
        # correct => skip the embedding call entirely. On a typical edit this
        # is one or two chunks out of sixty-five.
        existing = await mongo.existing_hashes()
        changed = [c for c in chunks if existing.get(c.chunk_id) != _sha256(c.text)]
        unchanged = len(chunks) - len(changed)

        logger.info("  %d changed, %d unchanged (no embedding call)", len(changed), unchanged)

        created = updated = 0
        for start in range(0, len(changed), BATCH):
            batch = changed[start : start + BATCH]
            texts = [c.text for c in batch]

            vectors = embed_passages(texts)
            sparse = sparse_passages(texts)

            documents = [
                _chunk_document(c, v, settings, resume_version, run_id)
                for c, v in zip(batch, vectors, strict=True)
            ]

            # Mongo FIRST. If this process dies now, the truth is stored and
            # Qdrant can be rebuilt from it.
            c_count, u_count = await mongo.upsert_chunks(documents)
            created += c_count
            updated += u_count

            await qdrant.upsert([to_point(d, s) for d, s in zip(documents, sparse, strict=True)])
            logger.info("  embedded %d/%d", min(start + BATCH, len(changed)), len(changed))

        # Unchanged chunks keep an OLD ingestRunId, which the sweep below
        # would read as stale. Stamp them with this run so they survive.
        if unchanged:
            changed_ids = {c.chunk_id for c in changed}
            await mongo.touch_chunks(
                [c.chunk_id for c in chunks if c.chunk_id not in changed_ids], run_id
            )

        # --- step 7: the stale sweep, same ids in both stores --------------
        stale = await mongo.sweep_stale(run_id)
        await qdrant.delete_chunks(stale)
        if stale:
            logger.info("  swept %d stale chunk(s): %s", len(stale), ", ".join(stale[:5]))

        duration = int((time.time() - started) * 1000)
        await mongo.finish_run(
            run_id,
            {
                "finishedAt": datetime.now(UTC),
                # "succeeded", not "success" — the validator's enum is
                # ['running','succeeded','failed'] and it rejected the write.
                # Exactly what a strict validator is for: a typo becomes a
                # failed write with a readable reason, not a row nothing can
                # query by status later.
                "status": "succeeded",
                "durationMs": duration,
                "counts": {
                    "itemsRead": len(chunks),
                    "chunksTotal": len(chunks),
                    "chunksCreated": created,
                    "chunksUpdated": updated,
                    "chunksUnchanged": unchanged,
                    "chunksDeleted": len(stale),
                    "embeddingCalls": len(changed),
                },
            },
        )

        logger.info(
            "✓ done in %dms — mongo %d chunks, qdrant %d points",
            duration,
            await mongo.count_chunks(),
            await qdrant.count(),
        )
        return 0

    except Exception as exc:
        # A failed run is RECORDED, not just logged. Otherwise the audit trail
        # shows only successes and the gap has to be inferred.
        await mongo.finish_run(
            run_id,
            {
                "finishedAt": datetime.now(UTC),
                "status": "failed",
                "durationMs": int((time.time() - started) * 1000),
                "error": f"{type(exc).__name__}: {exc}",
            },
        )
        logger.exception("ingest failed")
        return 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--from-mongo",
        action="store_true",
        help="rebuild Qdrant from MongoDB without calling the embedding model",
    )
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    return asyncio.run(run_ingest(from_mongo=args.from_mongo))


if __name__ == "__main__":
    raise SystemExit(main())
