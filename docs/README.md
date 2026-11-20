# Design documentation

| Document                                 | Purpose                                                                |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| System Architecture                      | Goals, quality drivers, container view, stack + rejected alternatives  |
| High-Level Design                        | Journeys, components, core flows, data model, API surface, phases      |
| Low-Level Design                         | Schemas, chunking, indexes, prompts, SSE contract, Compose, Actions    |
| [`04-data-model.md`](./04-data-model.md) | **Written.** Content model, chunking, collections, indexes, retrieval  |
| [`05-evaluation.md`](./05-evaluation.md) | **Written.** Eval layers, question set, quality gate, harness contract |
| [`adr/`](./adr)                          | Architecture Decision Records — one file per decision, append-only     |

## Accepted decisions

| ADR                                                                  | Decision                                                             |
| -------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [0001](./adr/0001-monorepo-and-package-manager.md)                   | Monorepo with npm workspaces, `apps/` + `packages/` layout           |
| [0002](./adr/0002-two-language-service-split.md)                     | Python owns AI, TypeScript owns the edge                             |
| [0003](./adr/0003-mongodb-as-single-store.md)                        | ~~One MongoDB for documents, vectors and logs~~ — superseded by 0005 |
| [0004](./adr/0004-deterministic-chunks-and-incremental-ingestion.md) | Deterministic chunk ids and content-hash incremental ingestion       |
| [0005](./adr/0005-qdrant-for-retrieval-mongo-as-system-of-record.md) | Qdrant owns retrieval, MongoDB is the system of record               |
| [0006](./adr/0006-retrieval-evaluation-and-the-quality-gate.md)      | Retrieval eval gates CI as a ratchet; answer eval does not           |

> The three top-level documents were drafted as Claude artifacts. Export them into
> this folder as `01-system-architecture.md`, `02-high-level-design.md` and
> `03-low-level-design.md` so the repo is the single source of truth and the
> documentation is reviewable in pull requests alongside the code.

## How these fit together

- **System Architecture** answers _why_ — the boundaries and the trade-offs.
- **HLD** answers _what_ — the components and how a request flows through them.
- **LLD** answers _how_ — the exact schemas, indexes, signatures and configs.
- **ADRs** record _when and why a decision changed_. Never edit an accepted ADR;
  supersede it with a new one.
