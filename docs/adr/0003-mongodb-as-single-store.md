# ADR-0003: One MongoDB for documents, vectors and logs

- **Status:** **superseded by [ADR-0005](./0005-qdrant-for-retrieval-mongo-as-system-of-record.md)**
- **Date:** 2026-11-20
- **Deciders:** Nikhunj Saraf

> **Superseded on 2026-11-20.** Retrieval moved to Qdrant; MongoDB remains the
> system of record. Two arguments below did not survive contact with
> measurement: the resource cost of a second stateful service was overstated
> (Qdrant's image is 303MB against 2.08GB for `mongodb-atlas-local`), and the
> author's existing Qdrant experience was never weighed at all. Kept unedited as
> the record of what was decided and why. See ADR-0005.

## Context

The system needs three kinds of storage: a vector index for retrieval,
operational records (conversation transcripts, ingestion audit), and evaluation
results. The usual RAG reference architecture reaches for a dedicated vector
database — Pinecone, Qdrant, Weaviate, pgvector — alongside a general-purpose
store.

Two constraints push against that here. The whole deployment must fit on free
infrastructure, which means every additional stateful service costs memory on a
shared-core ARM VM. And the corpus is roughly 60–150 chunks: under a megabyte of
vectors.

## Decision

MongoDB holds everything, using **Atlas Vector Search** (`$vectorSearch`) for
semantic retrieval and **Atlas Search** (`$search`) for the lexical half of
hybrid retrieval. Four collections: `chunks`, `conversations`, `ingest_runs`,
`eval_runs`.

Locally this runs as `mongodb/mongodb-atlas-local:8.0`, which bundles the same
Lucene-based search process Atlas uses. Atlas M0 (free) is the fallback if the
VM cannot carry it.

Every collection gets a `$jsonSchema` validator with
`validationAction: "error"`. MongoDB being schemaless is a deployment property,
not a licence to write undocumented documents.

## Alternatives considered

| Option                                             | Why rejected                                                                                                                                                                                                                                                                              |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Qdrant / Weaviate + Mongo                          | A second stateful service, its own memory budget, backups and failure modes — to index under a megabyte of vectors. Cost with no matching benefit at this scale.                                                                                                                          |
| PostgreSQL + pgvector                              | A genuinely strong single-store option, and arguably better hybrid search via `tsvector`. Rejected because Mongo was an explicit project requirement and the resume content model is naturally nested, with optional fields that would become a pile of nullable columns or JSONB anyway. |
| Plain `mongo` image + brute-force cosine in Python | Works at 150 chunks and needs no search engine at all — but the local and deployed query paths would then differ, which is the one thing you cannot afford in a retrieval system. The code must be written against the engine it will run against.                                        |
| FAISS file + Mongo for the rest                    | No server, very fast. But the index becomes a build artifact that must be shipped and kept in sync with the database, and ingestion can no longer be a stateless one-shot container.                                                                                                      |

## Consequences

- Positive: one stateful service to run, back up and reason about. One
  connection, one driver, one set of credentials.
- Positive: chunks and conversation logs are in the same database, so "show the
  chunks this answer cited" is a local query, not a cross-system join.
- Positive: `$search` gives real BM25 for free, which hybrid retrieval needs and
  which a bare vector database does not provide.
- Negative: **hard dependency on the Atlas-local image.** The plain `mongo`
  image cannot run this system at all. Documented loudly in `compose.yaml` and
  in the index script, which fails with an explicit message rather than a
  confusing one.
- Negative: Atlas Search index builds are asynchronous and eventually
  consistent. A fresh deploy can serve queries before the index is ready, so the
  health check must poll `$listSearchIndexes` rather than assume readiness.
- Negative: validators make partial updates stricter. Acceptable, because chunks
  are only ever written as whole-document upserts.
- Revisit if: the corpus grows past ~100k chunks, where a purpose-built vector
  store's quantisation and memory behaviour start to matter.
