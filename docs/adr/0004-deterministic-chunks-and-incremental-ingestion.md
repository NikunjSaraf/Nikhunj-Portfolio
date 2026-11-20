# ADR-0004: Deterministic chunk ids and content-hash incremental ingestion

- **Status:** accepted
- **Date:** 2026-11-20
- **Deciders:** Nikhunj Saraf

## Context

A requirement of the project is that updating the resume updates the chatbot:
push a change to `data/resume.json` and the knowledge base reflects it within
minutes, via a GitHub Action. Embedding calls cost time (and, if a hosted model
is ever used, money), and the trigger fires on every push to `main` — including
pushes that do not touch content at all.

The naive implementation is "drop the collection and re-embed everything." It is
simple and always correct, and it re-embeds a hundred chunks because you fixed a
typo, while leaving a window where the collection is empty and the chatbot has
no knowledge.

## Decision

Three mechanisms, each doing one job:

1. **Deterministic chunk ids.** `chunkId = "<section>.<sourceId>#<ordinal>"`,
   unique-indexed, used as the upsert key. The same content always produces the
   same id, so ingestion is idempotent — re-running it updates in place rather
   than duplicating, and there is never a window where content is missing.

2. **Content hashing.** `contentHash = sha256(text)`. Before embedding, fetch
   the existing `{chunkId, contentHash}` pairs. Equal hash means skip the
   embedding call entirely. A typo fix re-embeds one chunk, not a hundred.

3. **Ingest-run stale sweep.** Every chunk the run touches is stamped with the
   current `ingestRunId`. After upserting, `deleteMany({ingestRunId: {$ne:
runId}})`. Anything not produced by this run is no longer in the source file
   and is removed.

Plus a whole-file short-circuit: if `sha256(file)` matches the last succeeded
run's `resumeHash`, exit immediately. A content-free push costs one query.

A change to `embeddingModel` or `embeddingDim` bypasses the hash check and
forces a full re-embed, because vectors from different models are not comparable
and mixing them corrupts retrieval silently.

## Alternatives considered

| Option                                                 | Why rejected                                                                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drop and rebuild the collection                        | Correct and trivial, but re-embeds everything on every push and leaves a window with zero knowledge. At 150 chunks the cost is survivable; the empty window is not. |
| Random `_id` per chunk, delete-by-source before insert | No idempotency: re-running mid-failure duplicates content. Also makes a citation URL unstable across ingests.                                                       |
| Hash the whole file only, rebuild on change            | Still re-embeds everything whenever any field changes. The per-chunk hash is barely more code and is the entire saving.                                             |
| Mongo change streams / a watcher                       | Solves a problem we do not have. The source is a file in git, and the trigger is a push.                                                                            |

## Consequences

- Positive: a one-field resume edit costs one or two embedding calls.
- Positive: ingestion is safe to run concurrently with serving. Upserts are
  per-chunk, so a query landing mid-run sees a mix of old and new chunks — all
  valid, all citable. No locking, no index rebuild, no downtime.
- Positive: re-running a failed ingestion is always safe.
- Positive: `ingest_runs` becomes a real audit trail — you can answer "when did
  the bot learn this, and what changed?"
- Negative: **`resume.json` item ids become permanent API.** Renaming an id looks
  like a delete plus an insert: the old chunks are swept, new ones are embedded,
  and any citation link pointing at the old id breaks. Documented on the `slug`
  definition in the schema; the content validator enforces uniqueness but
  cannot detect a rename.
- Negative: `contentHash` is computed over the _final prefixed_ `text`, so
  changing a header template invalidates every chunk in that section. Correct
  behaviour — the embedded text really did change — but it makes template edits
  expensive, so get the templates right early.
- Revisit if: chunking becomes non-deterministic (e.g. an LLM-based semantic
  splitter), which would break assumption 1 and require storing a chunk's
  identity rather than deriving it.
