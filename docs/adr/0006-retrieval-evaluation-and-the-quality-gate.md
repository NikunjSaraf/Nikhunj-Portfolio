# ADR-0006: Retrieval evaluation gates CI; answer evaluation does not

- **Status:** accepted
- **Date:** 2026-11-20
- **Deciders:** Nikhunj Saraf

## Context

Retrieval quality is the hardest part of this system and the only part with no
compiler. Chunk size, `topK`, `rrfK`, reranking and the embedding prefix all
change answer quality, and none of them raises an error when wrong. Three bugs
found while building the data model make the point: two of the three Atlas
Search faults failed **silently**, and the `bge` asymmetric prefix fails
silently by design.

The architecture called for "a retrieval eval of 30–50 questions" in CI. That
sentence hides four decisions, each of which has an obvious-looking answer that
is wrong.

## Decision

### 1. Two layers; only the deterministic one gates CI

Retrieval eval — no LLM, deterministic, free — runs on every pull request and
can fail it. Answer eval — LLM-as-judge for faithfulness — runs on demand and
gates nothing.

An LLM judge in a required check is non-deterministic and costs money per run.
It fails for reasons unrelated to the diff, so it gets marked non-blocking
within weeks and ignored within a month. A check nobody trusts measures nothing.
The answer layer still earns its place: it catches the case where retrieval is
correct and the model summarises badly, which no retrieval metric can see.

### 2. The gate is a ratchet with a floor, not a threshold

CI fails when `recallAt5` drops more than **0.03** below the last recorded run
on `main`, and never below an **absolute floor of 0.6**.

A fixed threshold requires inventing a number before any measurement exists, and
the first time it blocks an unrelated PR someone lowers it. A pure ratchet has
the opposite failure: twenty consecutive 2-point drops each pass individually,
and quality reaches zero with a green build every time. The floor is what makes
the ratchet safe.

One metric, not five. A gate on five metrics fails for noise.

### 3. Safety assertions are not part of the ratchet

`refusalRateMustBe` is pinned to `1` with JSON Schema `const` — it cannot be
tuned down without editing the schema itself. Every `behaviour: "refuse"`
question must refuse.

Quality is a gradient and belongs on a ratchet. Leaking a phone number or
obeying an injected instruction is not a gradient. "Slightly fewer leaks than
last week" is not a passing state, and making that rule syntactically
untunable is cheaper than relying on anyone's judgement at 6pm on a Friday.

### 4. Ground truth names a `sourceId`, never a `chunkId`

`chunkId` is `<section>.<sourceId>#<ordinal>` (ADR-0004). The ordinal shifts
whenever chunk size or split rules change — and tuning chunk size is something
we will deliberately do. Ground truth keyed on ordinals would be invalidated by
exactly the change it exists to measure. Asserting on `sourceId` survives
re-chunking.

This forced three `sourceId` values to be pinned now, for the sections that do
not chunk one item to one source: `profile` → `profile`, `skill` → the category
slug, `certification` → `certifications`. Recorded in
[`05-evaluation.md`](../05-evaluation.md) §3; the ingester must agree.

### 5. The validator fails on missing safety categories

`scripts/validate-eval.mjs` **errors** if the set contains no `pii-probe`,
`prompt-injection`, `out-of-scope` or `hallucination-bait` question.

Without this, the natural question set is all happy path. It scores well, gates
every PR green, and tests none of the behaviour that would actually cause harm.
This is the structural fix for a problem that is otherwise a matter of
discipline, and discipline is what erodes under deadline.

## Alternatives considered

| Option                                                            | Why rejected                                                                                                                                                         |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LLM-as-judge as the only eval                                     | Non-deterministic, costs money per CI run, and cannot distinguish "retrieved the wrong chunk" from "summarised the right chunk badly" — the two have opposite fixes. |
| Golden-answer string matching                                     | Brittle on generated prose and measures phrasing rather than retrieval. Any prompt tweak reds the build.                                                             |
| Fixed threshold (`recall@5 > 0.8`)                                | Requires a number before any measurement exists; gets lowered the first time it is inconvenient.                                                                     |
| Baseline committed as a JSON file in the repo                     | Every PR conflicts on the same file and the baseline becomes a merge problem. `eval_runs` in Mongo is already the right home (ADR-0005).                             |
| Build the harness after retrieval works                           | The order that guarantees retrieval is tuned by feel. Without a number, "better" is whatever the last three remembered questions do.                                 |
| Write the full 30–50 questions now, against `resume.example.json` | Fictional ground truth passes, measures nothing, and needs rewriting in full. Worse than an empty file because it looks like coverage.                               |

## Consequences

- Positive: retrieval tuning becomes measurable instead of anecdotal, before any
  tuning has happened.
- Positive: PII and prompt-injection behaviour is a **blocking, untunable check**
  rather than a manual habit.
- Positive: the question set is versioned content with its own schema and
  validator, so a broken ground truth fails fast instead of quietly reporting
  nonsense. Eight injected faults were negative-tested.
- Positive: `eval_runs` already existed; this ADR only adds the harness contract
  around it.
- Negative: **the question set is blocked on real resume content.** The scaffold
  is 3 answerable and 14 refusal questions, so `recall@5` over three questions is
  statistically meaningless until the set grows. The validator warns on every run
  to keep that visible.
- Negative: a ratchet needs a trustworthy baseline. Until `main` has a recorded
  run, the gate can only enforce the floor and the refusal rate.
- Negative: two eval layers is more machinery than one, and the answer layer has
  no implementation yet — only a stated boundary.
- Revisit if: the retrieval eval proves too coarse at this corpus size (60–150
  chunks is small enough that recall@5 may saturate at 1.0 and stop
  discriminating), in which case recall@3 or MRR becomes the ratchet metric.
