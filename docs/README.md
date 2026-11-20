# Design documentation

| Document                                      | Purpose                                                              |
| --------------------------------------------- | -------------------------------------------------------------------- |
| System Architecture                           | Goals, quality drivers, container view, stack + rejected alternatives |
| High-Level Design                              | Journeys, components, core flows, data model, API surface, phases    |
| Low-Level Design                               | Schemas, chunking, indexes, prompts, SSE contract, Compose, Actions  |
| [`adr/`](./adr)                                | Architecture Decision Records — one file per decision, append-only   |

> The three top-level documents were drafted as Claude artifacts. Export them into
> this folder as `01-system-architecture.md`, `02-high-level-design.md` and
> `03-low-level-design.md` so the repo is the single source of truth and the
> documentation is reviewable in pull requests alongside the code.

## How these fit together

- **System Architecture** answers *why* — the boundaries and the trade-offs.
- **HLD** answers *what* — the components and how a request flows through them.
- **LLD** answers *how* — the exact schemas, indexes, signatures and configs.
- **ADRs** record *when and why a decision changed*. Never edit an accepted ADR;
  supersede it with a new one.
