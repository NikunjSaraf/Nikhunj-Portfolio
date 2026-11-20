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

| Section          | Shape   | Notes                                                        |
| ---------------- | ------- | ------------------------------------------------------------ |
| `profile`        | object  | `name`, `headline`, `summary`, `story`, links, contact        |
| `experience[]`   | array   | Roles, newest first. `endDate: null` means current.           |
| `projects[]`     | array   | `featured` promotes in the UI only, never in ranking.         |
| `skills[]`       | array   | **Flat**, with `category` on each entry.                      |
| `education[]`    | array   |                                                               |
| `publications[]` | array   | `abstract` is ingested — dense, high-signal text.             |
| `awards[]`       | array   |                                                               |
| `certifications[]` | array |                                                               |
| `faq[]`          | array   | Curated answers. **This is answer tier 3.**                   |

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
is *the same retrieval path* with a filter, not a separate lookup table. One code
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
a `story`, which *is* ingested. `scripts/validate-content.mjs` scans every
ingestible string for email and phone patterns and fails the build. Both layers
are needed; neither is sufficient.

---

## 3. Chunking

### Targets

| Parameter            | Value       | Why                                                                 |
| -------------------- | ----------- | ------------------------------------------------------------------- |
| Target size          | 180–320 tokens | Comfortably inside bge-small's 512-token window with headroom for the header. |
| Hard minimum         | 30 tokens   | Below this a chunk is noise; merge it into its neighbour.            |
| Overlap              | 50 tokens   | **Prose splits only.** Never overlap structured items.              |
| Split boundary       | paragraph → sentence → never mid-word | Splitting mid-sentence measurably hurts retrieval.  |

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

| Source                    | Chunks                                   | `section`       | Header template                                     |
| ------------------------- | ---------------------------------------- | --------------- | --------------------------------------------------- |
| `profile.summary`         | 1                                        | `profile`       | `About {name} — {headline}`                          |
| `profile.story`           | 1..n (prose split)                       | `profile`       | `About {name} — background`                          |
| `experience[i]`           | 1 from `summary`                         | `experience`    | `Experience — {role} at {company} ({start} – {end})` |
| `experience[i].story`     | 1..n (prose split)                       | `experience`    | same, + ` — context`                                 |
| `experience[i].highlights`| 1, or split every 6 bullets              | `experience`    | same, + ` — achievements`                            |
| `projects[i]`             | same three-way pattern as experience     | `project`       | `Project — {name} ({status})`                        |
| `skills`                  | **1 per category**, not per skill        | `skill`         | `Skills — {category}`                                |
| `education[i]`            | 1                                        | `education`     | `Education — {degree} {field}, {institution}`         |
| `publications[i]`         | 1, + prose split of `abstract`           | `publication`   | `Publication — {title} ({venue}, {date})`            |
| `awards[i]`               | 1                                        | `award`         | `Award — {title}, {issuer} ({date})`                 |
| `certifications`          | 1 chunk listing all                      | `certification` | `Certifications`                                     |
| `faq[i]`                  | 1 + **1 per variant**                    | `faq`           | `Q: {question}`                                       |

Grouping skills per category rather than per skill is deliberate: one skill is
~15 tokens, far below the useful minimum, and a visitor asking "what databases
does he know?" wants the category, not nine near-identical chunks competing for
the same slot.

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

| Collection      | Purpose                                     | Growth                      | Retention        |
| --------------- | ------------------------------------------- | --------------------------- | ---------------- |
| `chunks`        | The vector store. One doc per embedded unit. | ~60–150 docs                | Rebuilt by ingest |
| `conversations` | One doc per visitor session, turns embedded  | ~1 doc per visitor          | TTL 90 days      |
| `ingest_runs`   | Audit of every ingestion                    | ~1 doc per push             | Manual           |
| `eval_runs`     | Retrieval quality over time                 | ~1 doc per CI run           | Manual           |

Full definitions with field-level comments:
[`infra/mongo/init/01-indexes.js`](../infra/mongo/init/01-indexes.js). That file
is the executable version of this section — read it alongside this doc.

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
 6. embed + upsert       batch the embedding calls (32 at a time); bulk_write upserts by chunkId
 7. stale sweep          deleteMany({ ingestRunId: { $ne: runId } })   ← removes departed content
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

**The whole thing must be safe to run while the service is serving.** Upserts are
per-chunk, so at worst a query lands mid-run and sees a mix of old and new chunks
— both valid, both citable. There is no read-side locking and no index rebuild.

---

## 6. Retrieval

### Hybrid, fused in Python

Run both searches concurrently, then fuse:

```python
vector_hits, text_hits = await asyncio.gather(
    vector_search(query_embedding, limit=20),
    text_search(query_text, limit=20),
)
fused = reciprocal_rank_fusion(vector_hits, text_hits, k=60)
```

**Vector half** — semantic similarity:

```js
[
  { $vectorSearch: {
      index: 'chunks_vector',
      path: 'embedding',
      queryVector: [ /* 384 floats, query-prefixed */ ],
      numCandidates: 100,
      limit: 20,
      filter: { 'metadata.isCurated': false }
  }},
  { $project: {
      _id: 0, chunkId: 1, sourceId: 1, section: 1, text: 1, metadata: 1,
      score: { $meta: 'vectorSearchScore' }
  }}
]
```

**Lexical half** — exact terms, which embeddings are worst at. A visitor asking
"does he know Kubernetes?" wants a literal match, and `metadata.title` is boosted
because a hit on a job title or project name is a stronger signal than a hit in
body prose.

`text` is indexed twice through `multi`: the primary mapping uses
`lucene.english` (stemmed, so "engineering" matches "engineer") and the `exact`
multi uses `lucene.standard` (unstemmed, so "Atlas" does not match "atlases").
Querying both and letting the stronger signal win costs one extra clause. Note
that two mappings of the *same type* in an array are rejected by the server —
`multi` is the only way to index one field two ways:

```js
[
  { $search: {
      index: 'chunks_text',
      compound: {
        should: [
          { text: { query: q, path: 'text' } },
          { text: { query: q, path: { value: 'text', multi: 'exact' },
                    score: { boost: { value: 1.3 } } } },
          { text: { query: q, path: 'metadata.title',  score: { boost: { value: 2.0 } } } },
          { text: { query: q, path: 'metadata.skills', score: { boost: { value: 1.5 } } } }
        ],
        minimumShouldMatch: 1
      }
  }},
  { $limit: 20 },
  { $project: { _id: 0, chunkId: 1, sourceId: 1, section: 1, text: 1, metadata: 1,
               score: { $meta: 'searchScore' } } }
]
```

**Reciprocal Rank Fusion**, `k = 60`:

```
score(d) = Σ  1 / (k + rank_i(d))
         over each result list i that contains d
```

### Three Atlas Search traps, all found by the smoke test

The lexical index definition looks obvious and has three ways to fail silently.
Every one of these was hit while building
[`infra/mongo/init/01-indexes.js`](../infra/mongo/init/01-indexes.js), and
[`scripts/smoke-schema.js`](../scripts/smoke-schema.js) now guards all three.

1. **Nested fields must be mapped as a `document`.** Writing
   `"metadata.title": { type: 'string' }` at the top level of `mappings.fields`
   under `dynamic: false` is accepted without error — and then matches nothing,
   ever. The dotted key is simply ignored. `metadata` has to be
   `{ type: 'document', fields: { title: … } }`.

2. **Two mappings of the same type in an array are rejected.** The server
   answers `field contained multiple [string] type definitions`. `multi` is the
   only way to index one field two ways. This one at least fails loudly.

3. **`lucene.keyword` is the wrong analyzer for `metadata.skills`.** It emits the
   whole value as a single token on *both* sides, so the query
   `"Does he know FastAPI?"` becomes one token that can never match the stored
   token `fastapi` — and it is case-sensitive besides. `lucene.standard`
   lowercases and tokenises, so "FastAPI" in a sentence matches the skill id
   `fastapi`, and "vector search" matches `vector-search`.

Trap 3 is the dangerous one: the clause does not error, it just never
contributes. You would ship a "hybrid" retriever whose skill boost silently
never fires, and only notice as slightly worse answers.

### Why RRF

RRF uses **ranks, not scores**, which is the entire point: `$vectorSearchScore`
(cosine, 0–1) and `$searchScore` (Lucene BM25, unbounded) are not on the same
scale and cannot be added or averaged. Normalising them is fiddly and
distribution-dependent; ranks sidestep it. `k = 60` is the value from the
original RRF paper and a fine default — it damps the influence of top ranks just
enough that one list cannot dominate.

Fusing in Python rather than Mongo is deliberate: it is pure, unit-testable
without a database, and tunable without touching an index. MongoDB 8.1 adds a
`$rankFusion` stage that would move this server-side; the Atlas-local image is
8.0, and a tested pure function is worth more here than one less hop.

### Reranking

Fusion gives ~30 candidates. Take the top 20 to a cross-encoder
(`BAAI/bge-reranker-base`) and keep the best 5–8 for the prompt. A cross-encoder
reads query and passage *together* rather than comparing two independent vectors,
so it is far more accurate and far too slow to run over a whole corpus — which is
exactly why it belongs here, over a shortlist. Keep it behind
`RERANK_ENABLED` so the evaluation harness can measure what it actually buys.

### A sense of scale, stated honestly

A full resume produces roughly 60–150 chunks. At 384 dimensions that is under a
megabyte of vectors. **At this corpus size ANN indexing is irrelevant** — the
search is effectively exhaustive and vector recall is ~100% whatever you set
`numCandidates` to. All the retrieval quality comes from chunking, the contextual
headers, hybrid fusion and reranking; none of it comes from index tuning. Worth
knowing so you spend your effort where it pays, and worth saying out loud if
someone asks you about scale in an interview.

### Answer tiers, mapped to the data

| Tier          | Trigger                                   | Data path                                                               |
| ------------- | ----------------------------------------- | ----------------------------------------------------------------------- |
| 1 `llm`       | Normal                                     | Hybrid retrieve → rerank → LLM writes prose, cites `chunkId`s            |
| 2 `retrieval` | Circuit breaker open (quota, timeout, 5xx) | Same retrieval, **no LLM**. Render top chunks as formatted sections.     |
| 3 `curated`   | Breaker open **and** a curated hit         | Vector search with `filter: { 'metadata.isCurated': true }`; return `metadata.curatedAnswer` verbatim. |
| — `refusal`   | Best fused score < `RETRIEVAL_MIN_SCORE`   | "I don't have anything on that" + suggested questions. **No LLM call.**  |

Tier 2 works because **embeddings run locally**. Retrieval has no paid
dependency, so losing OpenAI costs you prose, not search. That is the whole
reason your "never show the visitor an error" requirement is satisfiable at the
architecture level instead of as a `try/except`.

The refusal tier matters as much as the others: a RAG bot that answers questions
it has no content for is worse than one that declines, because it will invent a
job you never had in front of someone deciding whether to hire you.

---

## 7. Open decisions

1. **Reranker on the free ARM VM.** `bge-reranker-base` is ~1.1GB in memory and
   CPU-only inference on shared ARM cores may be slower than acceptable.
   *Gate:* measure p95 rerank latency over 20 candidates on the actual VM before
   committing. Fallback is fusion-only, which is already decent.
2. **Conversation memory.** Right now each question is independent. Multi-turn
   ("what about the second one?") needs query rewriting from history, which adds
   an LLM call before retrieval and therefore a failure mode. *Recommendation:*
   ship single-turn, add rewriting only if real transcripts show people trying.
3. **`eval_runs` storage location.** Writing eval results to the production Mongo
   from CI means exposing the database to CI. *Recommendation:* keep eval results
   as CI artifacts and JSON in the repo; keep the collection for local runs only.
4. **Resume PDF as a second source.** Currently `resume.json` is the only input.
   If you later want the actual PDF ingested too, it needs its own `source` field
   on chunks and a parser; not worth it while the JSON is hand-maintained.
5. **Chunk-level feedback.** `turns[].feedback` exists in the schema but there is
   no UI for it yet. Cheap to add, and the only honest way to find out which
   answers are bad.
