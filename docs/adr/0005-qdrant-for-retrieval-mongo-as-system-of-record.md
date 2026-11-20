# ADR-0005: Qdrant owns retrieval, MongoDB is the system of record

- **Status:** accepted
- **Date:** 2026-11-20
- **Deciders:** Nikhunj Saraf
- **Supersedes:** [ADR-0003](./0003-mongodb-as-single-store.md)

## Context

ADR-0003 put everything in MongoDB and used Atlas Vector Search plus Atlas
Search for retrieval. That decision was implemented and verified working — 21
assertions passing against `mongodb/mongodb-atlas-local:8.0`. This ADR replaces
it, so the reasons need to be honest rather than retrofitted.

**The decisive factor is that the author has production experience with
Qdrant and none with Atlas Vector Search.** Retrieval quality is the hardest
and highest-risk part of this system. Building it on a tool already understood
removes risk from exactly the place that can least afford it. That is a
legitimate architectural input and it is the main one here; everything below is
secondary.

Two things ADR-0003 got wrong on the facts, found by measuring rather than
assuming:

- It claimed a second stateful service would cost meaningful memory on a free
  ARM VM. `qdrant/qdrant` is **303MB**, against **2.08GB** for
  `mongodb/mongodb-atlas-local` and **1.49GB** for plain `mongo`. Qdrant's image
  is smaller than the premium being paid for Atlas-local over plain Mongo, and
  Oracle's Always Free Ampere tier offers up to 4 OCPU / 24GB. Memory was never
  the binding constraint.
- It did not weigh author familiarity at all, which in hindsight was the most
  important variable in the decision.

Three implementation traps were also found in the Atlas Search definition, two
of which failed **silently**: dotted paths such as `"metadata.title"` are
accepted under `dynamic: false` and then never match, and `lucene.keyword` on
`metadata.skills` tokenises the whole query as one term so a natural question
could never match a skill id. Neither raised an error. That is not a reason to
abandon Atlas Search — the traps are now documented and guarded — but it does
say something about how much tacit knowledge the tool assumes.

## Decision

Two stores, split strictly by role:

```
MongoDB (plain mongo:8.0 — no Atlas Search)     ── SYSTEM OF RECORD
  chunks          canonical: text, metadata, embedding, contentHash, ingestRunId
  conversations   transcripts, TTL 90d
  ingest_runs     audit
  eval_runs       retrieval quality over time

Qdrant (qdrant:v1.12.5)                          ── DERIVED INDEX
  portfolio_chunks   dense ("dense", 384, cosine)
                     sparse ("lexical", modifier: idf)
                     payload = retrieval metadata
```

**`chunks.embedding` stays in MongoDB.** This is the decision that makes the
split safe. Qdrant holds no information that does not exist in Mongo, so it can
be dropped and rebuilt with **zero embedding calls** — read Mongo, upsert
points. Losing the Qdrant volume is a two-minute `make rebuild-index`, not an
incident. The split is a cache relationship, not a partition.

The explicitly rejected alternative is the obvious reading of "use both":
putting vectors in Qdrant and text in Mongo, so every query must hit both to
assemble a result and every write must succeed in both to stay consistent. That
is split-brain by construction.

### Verified against the pinned image before adopting

`scripts/smoke-qdrant.py`, 13 assertions, all passing on `qdrant:v1.12.5`:

- named dense + sparse vectors in one collection
- sparse scoring with server-side IDF (`modifier: idf`)
- `prefetch(dense, sparse)` + `query: {fusion: rrf}` — hybrid retrieval and
  fusion in **one round trip**, server-side; `dbsf` available as an alternative
- payload filters, including array fields and the curated-answer filter
- `delete`-by-filter on `ingestRunId`, which is ADR-0004's stale sweep
- **arbitrary string point ids are rejected (HTTP 400)**

That last point is a real constraint discovered by testing: Qdrant point ids
must be uint64 or UUID. `chunkId` therefore becomes
`uuid5(NAMESPACE_URL, chunkId)` for the point id, with the readable `chunkId`
carried in the payload and indexed. ADR-0004's determinism survives — uuid5 is
a pure function of the chunk id — but the mapping has to be written down or it
will be rediscovered painfully.

## Alternatives considered

| Option                                            | Why rejected                                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep ADR-0003 (Mongo only)                        | Genuinely works and is verified. Rejected because it builds the highest-risk component on the tool the author knows least, for no offsetting benefit now that the resource argument has been measured and found empty. |
| Qdrant for vectors, Mongo for text and metadata   | The naive "use both". Every query becomes Qdrant → ids → Mongo fetch; every write and every delete must succeed in two stores with no transaction between them. Consistency bugs instead of retrieval work.            |
| Qdrant only, payload as the chunk store           | Drops a real document store for transcripts, audit and evaluation, and Mongo was an explicit project requirement. Qdrant's payload is not a document database.                                                         |
| Prototype both behind one interface, then measure | The most rigorous option and the best interview story, but roughly doubles the retrieval work before a single answer is produced. Worth revisiting once the pipeline exists and the eval harness can judge fairly.     |

## Consequences

- Positive: the riskiest component is built on familiar tooling.
- Positive: hybrid retrieval and fusion happen **server-side in one round trip**
  instead of two concurrent queries fused in Python. §6 of the data model gets
  simpler, and the hand-written RRF goes away.
- Positive: `mongodb/mongodb-atlas-local` (2.08GB, with an embedded Lucene
  process) is replaced by plain `mongo` plus a 303MB Qdrant. Likely net-lighter,
  and the Mongo half is now an ordinary database anyone can run.
- Positive: Qdrant ships a web dashboard at `:6333/dashboard`, which makes
  inspecting retrieval results during development markedly easier than reading
  `$search` explain output.
- Negative: **a second stateful service**, permanently. One more thing to run,
  upgrade, monitor, and include in a health check. This is the real price and it
  does not go away.
- Negative: ingestion now has two write paths. Mitigated, not eliminated: write
  Mongo first, then Qdrant; mark the run failed if either fails; re-running is
  always safe because `chunkId` and its uuid5 are deterministic.
- Negative: **the Atlas Vector Search experience is given up**, which had its own
  value on a portfolio. Chosen knowingly.
- Negative: the verified Atlas Search work from ADR-0003 is discarded. Roughly
  90% of the data model survives untouched — collections, validators,
  `chunkId`/`contentHash`/`ingestRunId`, the whole ingestion lifecycle — but the
  two search index definitions and their 8 smoke assertions are gone.
- Revisit if: operating two stores proves more painful than the familiarity is
  worth, or if the prototype-both option becomes affordable once the evaluation
  harness exists and can judge the two fairly on real content.
