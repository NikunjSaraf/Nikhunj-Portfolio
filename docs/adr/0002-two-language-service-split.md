# ADR-0002: Python owns AI, TypeScript owns the edge

- **Status:** accepted
- **Date:** 2026-11-20
- **Deciders:** Nikhunj Saraf

## Context

The whole point of the site is a retrieval-augmented chat over my own content.
The AI work (chunking, embeddings, hybrid retrieval, reranking, prompting,
evaluation) lives in Python's ecosystem. The edge work (long-lived SSE streams,
per-IP rate limiting, caching, input validation, sharing types with the React
app) is where Node/TypeScript is strongest.

A single Python service could serve the browser directly. That would be _less_
code — and it is the honest default for a portfolio.

## Decision

Two services:

- **`apps/ai-service` (FastAPI, fully async)** — the only component that knows
  about embeddings, Mongo vector search, prompts or the LLM. Never public.
- **`apps/gateway` (NestJS)** — the only component the browser can reach. Auth,
  CORS, per-IP rate limiting, input sanitation and prompt-injection screening,
  response caching, and relaying the SSE stream. Shares `packages/contracts`
  with the web app so the API contract is compile-time checked on both sides.

The gateway stays **thin**: no business logic, no retrieval knowledge. If a
feature needs to know what a chunk is, it belongs in the AI service.

## Alternatives considered

| Option                               | Why rejected                                                                                                                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FastAPI only, browser → FastAPI      | Simplest and perfectly adequate — but loses the shared-types story with React, and mixes edge concerns into the AI service. Rejected on purpose: this project doubles as a system-design showcase. |
| Node only, AI via API calls          | Gives up the Python ML ecosystem, which is the core of the project.                                                                                                                                |
| Three services (split ingestion out) | Ingestion is a batch job, not a service. It runs as a one-shot container from the same image (`ingest` profile in Compose).                                                                        |

## Consequences

- Positive: a clean service boundary with a defensible reason, and the edge can
  be hardened without touching AI code.
- Positive: ingestion, retrieval and evaluation stay in one Python codebase.
- Negative: two toolchains, two Dockerfiles, two lint/test setups, and one extra
  network hop per request. Accepted.
- Negative: the internal hop must be secured — `INTERNAL_API_KEY` on the
  `x-internal-key` header, and the AI service is only on the `backend` network.
- Revisit if: the gateway starts accumulating logic, which would mean the
  boundary is in the wrong place.
