# Data Model

> Status: **designed, not yet implemented.** This document is the contract the
> ingestion and retrieval code is written against. If the code disagrees with
> this file, one of the two is a bug — decide which and fix it in the same PR.

---

## 1. Principles

1. **One source of truth.** `data/resume.json` is the only place content is
   authored. Everything else is derived and can be rebuilt from it by running
   ingestion. If you ever find yourself editing content in Mongo, the design has
   failed.
2. **Derived data is disposable, and says where it came from.** Every chunk
   records its source item, its content hash, and the ingest run that wrote it.
   You can always answer "where did this answer come from, and when did the bot
   learn it?"
3. **Idempotent ingestion.** Running ingestion twice over unchanged content
   makes zero embedding calls and zero writes. This is what makes "on every
   push" an acceptable trigger.
4. **Validate at the boundary.** JSON Schema guards the file, a content
   validator guards the cross-references, and Mongo `$jsonSchema` validators
   guard the collections. A malformed document is rejected where it is written,
   not discovered three layers later.
5. **Contact details are never embedded.** Structurally, not by convention.

---

## 2. The source of truth: `data/resume.json`

Schema: [`data/resume.schema.json`](../data/resume.schema.json).
Fully worked example: [`data/resume.example.json`](../data/resume.example.json).
Validator: `npm run validate:content`.

### Sections

| Section            | Shape  | Notes                                                  |
| ------------------ | ------ | ------------------------------------------------------ |
| `profile`          | object | `name`, `headline`, `summary`, `story`, links, contact |
| `experience[]`     | array  | Roles, newest first. `endDate: null` means current.    |
| `projects[]`       | array  | `featured` promotes in the UI only, never in ranking.  |
| `skills[]`         | array  | **Flat**, with `category` on each entry.               |
| `education[]`      | array  |                                                        |
| `publications[]`   | array  | `abstract` is ingested — dense, high-signal text.      |
| `awards[]`         | array  |                                                        |
| `certifications[]` | array  |                                                        |
| `faq[]`            | array  | Curated answers. **This is answer tier 3.**            |

### Three field decisions worth defending

**`story` on profile, experience and project.** Bullet points state outcomes;
stories explain reasoning. "Tell me about a hard technical decision he made" is
only answerable from a `story` field. In practice this one field does more for
answer quality than every highlight combined, because a resume bullet is
compressed past the point of being useful as retrieval context. Writing these is
the highest-leverage content work you will do on this project.

**`skills` is a flat array, not a nested map.** A nested
`{"languages": ["Python"]}` makes each skill a bare string with no identity. Flat
entries get a stable `id` (so experience can reference them and CI can check the
link), a `level`, and crucially a `context` — "built the async retrieval layer
with it" retrieves far better than the token `Python`.

**`faq[]` lives in the source of truth, not in code.** The curated answers are
ingested like everything else and marked `isCurated`, so the degraded answer tier
is _the same retrieval path_ with a filter, not a separate lookup table. One code
path, one place to author content.

### Contact exclusion, concretely

The ingester holds an explicit exclusion list:

```python
RAG_EXCLUDED_PATHS = frozenset({"profile.contact"})
```

Nothing under `profile.contact` is ever read by ingestion, so no chunk can
contain your email or phone, so the model cannot recite them. The web app renders
those fields straight from the JSON file it already bundles — it never asks the
API for them.

That protects the structured field. It does **not** protect an email pasted into
a `story`, which _is_ ingested. `scripts/validate-content.mjs` scans every
ingestible string for email and phone patterns and fails the build. Both layers
are needed; neither is sufficient.

---

## 3. Chunking

### Targets

| Parameter      | Value                                 | Why                                                                           |
| -------------- | ------------------------------------- | ----------------------------------------------------------------------------- |
| Target size    | 180–320 tokens                        | Comfortably inside bge-small's 512-token window with headroom for the header. |
| Hard minimum   | 30 tokens                             | Below this a chunk is noise; merge it into its neighbour.                     |
| Overlap        | 50 tokens                             | **Prose splits only.** Never overlap structured items.                        |
| Split boundary | paragraph → sentence → never mid-word | Splitting mid-sentence measurably hurts retrieval.                            |

### Every chunk gets a contextual header

This is the single highest-value trick in the whole pipeline. A chunk taken from
the middle of a story reads:

> I moved embeddings to a local quantised model behind a warm pool, which cut p99
> from 2.1s to 340ms…

Which job was that? The text does not say. So the embedded text is always
prefixed:

```
Experience — Senior Backend Engineer at Northwind Labs (2024-03 – present)
I moved embeddings to a local quantised model behind a warm pool, …
```

Two wins for one line: the embedding carries the context, so "what did he do at
Northwind?" matches; and the chunk is self-describing when rendered as a
citation, so the UI needs no extra lookup.

Store the prefixed text in `text`. What you embed and what you display must be
the same string, or citations will not match answers.

### Rules per section

| Source                     | Chunks                               | `section`       | Header template                                      |
| -------------------------- | ------------------------------------ | --------------- | ---------------------------------------------------- |
| `profile.summary`          | 1                                    | `profile`       | `About {name} — {headline}`                          |
| `profile.story`            | 1..n (prose split)                   | `profile`       | `About {name} — background`                          |
| `experience[i]`            | 1 from `summary`                     | `experience`    | `Experience — {role} at {company} ({start} – {end})` |
| `experience[i].story`      | 1..n (prose split)                   | `experience`    | same, + ` — context`                                 |
| `experience[i].highlights` | 1, or split every 6 bullets          | `experience`    | same, + ` — achievements`                            |
| `projects[i]`              | same three-way pattern as experience | `project`       | `Project — {name} ({status})`                        |
| `skills`                   | **1 per category**, not per skill    | `skill`         | `Skills — {category}`                                |
| `education[i]`             | 1                                    | `education`     | `Education — {degree} {field}, {institution}`        |
| `publications[i]`          | 1, + prose split of `abstract`       | `publication`   | `Publication — {title} ({venue}, {date})`            |
| `awards[i]`                | 1                                    | `award`         | `Award — {title}, {issuer} ({date})`                 |
| `certifications`           | 1 chunk listing all                  | `certification` | `Certifications`                                     |
| `faq[i]`                   | 1 + **1 per variant**                | `faq`           | `Q: {question}`                                      |

Grouping skills per category rather than per skill is deliberate: one skill is
~15 tokens, far below the useful minimum, and a visitor asking "what databases
does he know?" wants the category, not nine near-identical chunks competing for
the same slot.

### `sourceId` where there is no item id

Most sections chunk one resume item to one source, so `sourceId` is that item's
`id`. Three do not, and their `sourceId` is pinned so that the ingester, the
citation UI and the eval ground truth cannot disagree:

| Section         | `sourceId`        | Example `chunkId`                |
| --------------- | ----------------- | -------------------------------- |
| `profile`       | `profile`         | `profile.profile#1`              |
| `skill`         | the category slug | `skill.databases#0`              |
| `certification` | `certifications`  | `certification.certifications#0` |

This was forced by the evaluation design: ground truth references a `sourceId`
rather than a full `chunkId`, because ordinals shift whenever chunk size changes
([ADR-0006](./adr/0006-retrieval-evaluation-and-the-quality-gate.md)). Without
pinning these three, a third of the corpus could not be referenced by a test.
`scripts/validate-eval.mjs` enforces them.

FAQ variants each become their own chunk with the same `sourceId` and the same
`metadata.curatedAnswer`. Embedding three phrasings of one question is the
cheapest recall improvement available — no model change, no reranker, just more
surface area on the question side.

### The embedding prefix trap

`BAAI/bge-small-en-v1.5` is **asymmetric**. It expects:

- **Passages** (what you store): embedded with **no prefix**.
- **Queries** (what a visitor types): prefixed with
  `Represent this sentence for searching relevant passages: `

Get this wrong and nothing errors. Retrieval just gets quietly worse, by a few
points of recall, in a way you will not notice without the evaluation harness.
Put the prefix in one function used by both query paths and write a test that
asserts it.

---

## 4. Collections

MongoDB is the **system of record**. Qdrant is a **derived index** holding only
what Mongo already has (ADR-0005).

| Store  | Collection         | Purpose                                              | Growth         | Retention              |
| ------ | ------------------ | ---------------------------------------------------- | -------------- | ---------------------- |
| Mongo  | `chunks`           | Canonical chunk: text, metadata, **embedding**, hash | ~60–150 docs   | Rebuilt by ingest      |
| Mongo  | `conversations`    | One doc per visitor session, turns embedded          | ~1 per visitor | TTL 90 days            |
| Mongo  | `ingest_runs`      | Audit of every ingestion                             | ~1 per push    | Manual                 |
| Mongo  | `eval_runs`        | Retrieval quality over time                          | ~1 per CI run  | Manual                 |
| Qdrant | `portfolio_chunks` | Dense + sparse vectors, payload = filter metadata    | ~60–150 points | Rebuildable from Mongo |

**Why `embedding` is stored in Mongo when Qdrant is the query engine:** it makes
Qdrant disposable. Dropping and rebuilding the collection costs zero embedding
calls — read Mongo, upsert points. Without this, losing the Qdrant volume would
mean re-embedding everything, and the two-store split would be a real
consistency hazard instead of a cache relationship.

Full definitions with field-level comments:
[`infra/mongo/init/01-indexes.js`](../infra/mongo/init/01-indexes.js) and
[`scripts/apply-qdrant.py`](../scripts/apply-qdrant.py). Those files are the
executable version of this section — read them alongside this doc.

### `chunks`

```js
{
  _id:            ObjectId,
  chunkId:        "experience.northwind-labs-senior-backend#2", // deterministic, unique
  sourceId:       "northwind-labs-senior-backend",
  section:        "experience",
  ordinal:        2,

  text:           "Experience — Senior Backend Engineer at …\nI moved embeddings …",
  tokenCount:     241,

  embedding:      [ /* exactly 384 doubles */ ],
  embeddingModel: "BAAI/bge-small-en-v1.5",
  embeddingDim:   384,
  contentHash:    "a3f1…",          // sha256(text)

  metadata: {
    title:     "Senior Backend Engineer at Northwind Labs",
    subtitle:  "2024-03 – present",
    dateStart: "2024-03",
    dateEnd:   null,
    skills:    ["python", "fastapi", "mongodb"],
    tags:      [],
    url:       null,
    anchor:    "experience-northwind-labs-senior-backend",
    isCurated: false,
    curatedAnswer: null
  },

  resumeVersion: 1,
  ingestRunId:   "01JD2K…",
  ingestedAt:    ISODate,
  updatedAt:     ISODate
}
```

**`chunkId` is `<section>.<sourceId>#<ordinal>` and it is the upsert key.** That
single decision is what makes ingestion idempotent: the same content always
produces the same id, so re-running upserts in place instead of duplicating. It
is also why `resume.json` item ids must never change after they ship — a renamed
id looks like a delete plus an insert, and any citation link pointing at the old
one breaks.

**`contentHash` is the incremental-ingest key.** Hash equal ⇒ skip the embedding
call entirely. On a typical resume edit that is one or two chunks re-embedded out
of a hundred.

**`ingestRunId` is the stale-sweep key.** See the lifecycle below.

**The validator pins `embedding` to exactly `EMBEDDING_DIMENSIONS` items.** A
wrong-length vector is rejected at insert time with a clear message, rather than
surfacing later as an opaque `$vectorSearch` failure.

### `conversations`

Turns are **embedded in the parent document**, not a separate `messages`
collection. A session has at most 50 turns and is read in its entirety or not at
all, so embedding gives one read per conversation and an atomic `$push` append.
A separate collection would buy unbounded growth we do not want and a join we
would never use. The validator caps `turns` at 50 so one document can never grow
without limit.

Two privacy decisions baked into the shape:

- **`ipHash`, never a raw IP.** `sha256(ip + server_salt)`. Enough to group
  requests for abuse detection, not enough to identify a person.
- **`userAgentFamily`, not the full UA string.** `"Chrome"` is all the analytics
  value; the full string is a fingerprint.

`expiresAt` is set explicitly to `lastMessageAt + 90 days` on every append, with
a TTL index at `expireAfterSeconds: 0`. The application owns the retention
window, so changing it is a config change rather than an index rebuild.

**`tier` on each assistant turn is the metric that matters most.** Counting how
often answers came from `llm` versus `retrieval` versus `curated` is how you know
whether the graceful-degradation story is actually working, instead of assuming.

---

## 5. Ingestion lifecycle

```
 1. read + validate      data/resume.json against the JSON Schema; abort on failure
 2. short-circuit        sha256(file) == last succeeded run's resumeHash → exit 0, nothing to do
 3. open run             insert ingest_runs { runId, status: "running", … }
 4. build chunks         apply §3 rules → list of (chunkId, text, metadata), in memory
 5. diff                 fetch existing { chunkId, contentHash } for all built ids
                           hash equal      → unchanged: touch ingestRunId only, no embedding
                           hash differs    → updated:   re-embed
                           id absent       → created:   embed
 6. embed + upsert       batch the embedding calls (32 at a time)
                         a) Mongo  bulk_write upserts by chunkId        ← durable first
                         b) Qdrant upsert points, id = uuid5(chunkId)   ← derived second
 7. stale sweep          BOTH stores, same predicate:
                         Mongo   deleteMany({ ingestRunId: { $ne: runId } })
                         Qdrant  delete(filter: must_not ingestRunId == runId)
 8. close run            update ingest_runs with counts, duration, status: "succeeded"
```

Step 7 is the part people leave out and regret. Without it, deleting a job from
your resume leaves its chunks in the index forever, and the chatbot keeps
confidently answering questions about a role you removed. Because every chunk the
run touched carries the current `ingestRunId`, anything with a different value
was not produced by this run and therefore no longer exists in the source.

Step 2 is what makes the GitHub Action safe to fire on every push to `main`: a
push that did not touch content costs one hash and one query.

**Model change forces a full re-embed.** If `embeddingModel` or `embeddingDim`
differs from what is stored, every chunk must be re-embedded regardless of
content hash — vectors from different models are not comparable, and mixing them
silently corrupts retrieval. Detect this at step 5 and skip the hash check.

**Mongo is written before Qdrant, always.** If the Qdrant write fails, the run
is marked failed and Mongo holds the truth, so re-running — or
`make rebuild-index` — restores consistency with no embedding calls. If the
order were reversed, a crash in between would leave the index serving chunks
whose text does not exist.

**The whole thing must be safe to run while the service is serving.** Upserts are
per-chunk, so at worst a query lands mid-run and sees a mix of old and new chunks
— both valid, both citable. There is no read-side locking and no index rebuild.

---

## 6. Retrieval

Retrieval happens entirely in **Qdrant** (ADR-0005). MongoDB is never queried on
the request path — it is the system of record, not the query engine.

### The point id constraint

**Qdrant point ids must be uint64 or UUID.** An arbitrary string is rejected
with HTTP 400 — verified, not assumed. So:

```python
point_id = uuid.uuid5(uuid.NAMESPACE_URL, chunk_id)   # the Qdrant id
payload["chunkId"] = chunk_id                          # the readable identity
```

`uuid5` is a pure function of the chunk id, so ADR-0004's determinism survives
intact: the same chunk always maps to the same point, and upserts stay
idempotent. But the readable `chunkId` must be carried in the payload (and
indexed) because that is what citations, logs and the stale sweep refer to.

### Collection shape

```python
{
  "vectors":        { "dense":   { "size": 384, "distance": "Cosine" } },
  "sparse_vectors": { "lexical": { "modifier": "idf" } },
}
```

Both vectors are **named**, including the dense one. An unnamed default vector
cannot have a second vector added later without a full rebuild, and that is a
cheap mistake to avoid up front.

`modifier: "idf"` makes Qdrant compute inverse document frequency server-side,
turning raw term weights into BM25-style scoring without the client tracking
corpus statistics.

Payload fields indexed for filtering: `chunkId`, `sourceId`, `section`,
`isCurated`, `ingestRunId`, `skills`, `tags`. Provisioned by
[`scripts/apply-qdrant.py`](../scripts/apply-qdrant.py).

### Hybrid search in one round trip

```python
client.query_points(
    collection_name=COLLECTION,
    prefetch=[
        models.Prefetch(query=dense_vec,  using="dense",   limit=20,
                        filter=not_curated),
        models.Prefetch(query=sparse_vec, using="lexical", limit=20,
                        filter=not_curated),
    ],
    query=models.FusionQuery(fusion=models.Fusion.RRF),
    limit=8,
    with_payload=True,
)
```

Both halves run **server-side, in parallel, fused before the response is
built**. Compared with the superseded design — two concurrent Mongo aggregations
plus a hand-written RRF in Python — this removes a network round trip, a fusion
implementation, and the tests for it.

`Fusion.DBSF` (distribution-based score fusion) is available as an alternative
and is worth measuring once the evaluation harness exists; RRF is the safer
default because it uses ranks rather than scores and therefore cannot be skewed
by one retriever having a wider score distribution than the other.

Note the filter is applied **inside each prefetch**, not at the top level. A
top-level filter on a fusion query would be applied after fusion, which wastes
candidate slots on documents that are about to be discarded.

### Answer tiers, mapped to the data

| Tier          | Trigger                                    | Data path                                                                   |
| ------------- | ------------------------------------------ | --------------------------------------------------------------------------- |
| 1 `llm`       | Normal                                     | Hybrid query → rerank → LLM writes prose, cites `chunkId`s                  |
| 2 `retrieval` | Circuit breaker open (quota, timeout, 5xx) | Same query, **no LLM**. Render top payloads as formatted sections.          |
| 3 `curated`   | Breaker open **and** a curated hit         | Dense query filtered to `isCurated: true`; return `curatedAnswer` verbatim. |
| — `refusal`   | Best fused score < `RETRIEVAL_MIN_SCORE`   | "I don't have anything on that" + suggested questions. **No LLM call.**     |

Tier 2 works because **embeddings run locally**. Retrieval has no paid
dependency, so losing OpenAI costs you prose, not search. That is the whole
reason the "never show the visitor an error" requirement is satisfiable at the
architecture level instead of as a `try/except`.

The refusal tier matters as much as the others: a RAG bot that answers questions
it has no content for is worse than one that declines, because it will invent a
job you never had in front of someone deciding whether to hire you.

### Reranking

Fusion gives ~30 candidates. Take the top 20 to a cross-encoder
(`BAAI/bge-reranker-base`) and keep the best 5–8 for the prompt. A cross-encoder
reads query and passage _together_ rather than comparing two independent
vectors, so it is far more accurate and far too slow to run over a whole corpus
— which is exactly why it belongs here, over a shortlist. Keep it behind
`RERANK_ENABLED` so the evaluation harness can measure what it actually buys.

### A sense of scale, stated honestly

A full resume produces roughly 60–150 chunks. At 384 dimensions that is under a
megabyte of vectors. **At this corpus size ANN indexing is irrelevant** — the
search is effectively exhaustive and vector recall is ~100% whatever limits you
set. All the retrieval quality comes from chunking, the contextual headers,
hybrid fusion and reranking; none of it comes from index tuning. Worth knowing
so you spend your effort where it pays, and worth saying out loud if someone
asks you about scale in an interview.

### Rebuilding the index

Because `chunks.embedding` lives in Mongo, the Qdrant collection is disposable:

```bash
make rebuild-index   # apply-qdrant.py --recreate, then re-upsert from Mongo
```

That target expects the ingest CLI to support two modes:

| Invocation                                                | Reads             | Embeds              | Writes             |
| --------------------------------------------------------- | ----------------- | ------------------- | ------------------ |
| `python -m portfolio_ai.ingest --source data/resume.json` | the content file  | changed chunks only | Mongo, then Qdrant |
| `python -m portfolio_ai.ingest --from-mongo`              | `chunks` in Mongo | nothing             | Qdrant only        |

`--from-mongo` is the rebuild path and must never call the embedding model —
if it does, the "Qdrant is disposable" property is not real.

Zero embedding calls, no content re-read, no downtime beyond the rebuild itself.
This is what makes the two-store split safe rather than a consistency hazard —
Qdrant holds no information that does not already exist in Mongo.

## 7. Open decisions

1. **Reranker on the free ARM VM.** `bge-reranker-base` is ~1.1GB in memory and
   CPU-only inference on shared ARM cores may be slower than acceptable.
   _Gate:_ measure p95 rerank latency over 20 candidates on the actual VM before
   committing. Fallback is fusion-only, which is already decent.
2. **Conversation memory.** Right now each question is independent. Multi-turn
   ("what about the second one?") needs query rewriting from history, which adds
   an LLM call before retrieval and therefore a failure mode. _Recommendation:_
   ship single-turn, add rewriting only if real transcripts show people trying.
3. **`eval_runs` storage location.** Writing eval results to the production Mongo
   from CI means exposing the database to CI. _Recommendation:_ keep eval results
   as CI artifacts and JSON in the repo; keep the collection for local runs only.
4. **Resume PDF as a second source.** Currently `resume.json` is the only input.
   If you later want the actual PDF ingested too, it needs its own `source` field
   on chunks and a parser; not worth it while the JSON is hand-maintained.
5. **How sparse vectors get generated.** Qdrant computes IDF server-side, but
   the term/weight vector itself is produced client-side. Options: FastEmbed's
   BM25 model (adds a dependency, well-tested), or a simple tokenise + count
   with the same analyzer rules on both sides (no dependency, one more thing to
   get subtly wrong). _Recommendation:_ FastEmbed, and assert in a test that the
   query and passage paths use the same tokeniser — the same class of bug as the
   bge prefix trap in §3.
6. **Chunk-level feedback.** `turns[].feedback` exists in the schema but there is
   no UI for it yet. Cheap to add, and the only honest way to find out which
   answers are bad.
