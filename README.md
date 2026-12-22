# Nikhunj Portfolio — AI-Powered Portfolio with RAG Chat

A dark/futuristic 3D portfolio where visitors can **ask questions about me** and get
grounded, cited answers streamed back in real time.

`data/resume.json` is the single source of truth: the UI renders from it and the RAG
pipeline ingests from it. Change that one file and both the site and the chatbot update.

---

## What is actually deployed

**The live site has no backend.** Retrieval runs in the visitor's browser: BM25
over the resume chunks, plus `bge-small` embeddings computed at build time by
the Python service, fused with reciprocal rank fusion. The vectors ship with the
bundle — 65 chunks is 98KB, far too little to justify a vector database, let
alone a host that sleeps when idle.

There is no LLM tier in that mode, because an API key cannot ship to a browser.
Answers are curated passages or retrieved text, labelled as such.

The full stack below is real, runs locally with `make up`, and is what the
gateway and AI service are for. It is not what serves nikunjsaraf.github.io.
See [docs/07-deployment.md](docs/07-deployment.md).

## Architecture at a glance

```
Browser  ──  apps/web          React + Vite + TS, R3F, Framer Motion   → GitHub Pages (static)
   │ HTTPS + SSE
   ▼
infra/caddy  ─ TLS termination + reverse proxy
   │
   ▼
apps/gateway ──  NestJS BFF    auth, rate limit, cache, input guards, SSE relay
   │ HTTP (internal)
   ▼
apps/ai-service ── FastAPI     ingest → hybrid retrieve → rerank → LLM → stream
   │
   ├──► Qdrant     RETRIEVAL INDEX  dense + sparse vectors, server-side fusion
   │                                derived — rebuildable from Mongo
   └──► MongoDB    SYSTEM OF RECORD chunks (incl. vectors), transcripts, audit
```

Two languages on purpose: **Python owns all AI**, **TypeScript owns the edge** and shares
types with the frontend via `packages/contracts`.

Two stores on purpose: **Mongo is durable truth, Qdrant is a disposable query
index.** Chunks keep their vectors in Mongo, so Qdrant can be dropped and
rebuilt with zero embedding calls ([ADR-0005](./docs/adr/0005-qdrant-for-retrieval-mongo-as-system-of-record.md)).

Full detail: [`docs/`](./docs) — architecture, HLD, LLD, ADRs, and the
[data model](./docs/04-data-model.md), which is the contract the ingestion and
retrieval code is written against.

---

## Repository layout

```
.
├─ apps/
│  ├─ web/            React + Vite + TypeScript frontend (static build)
│  ├─ gateway/        NestJS BFF: the only service the browser talks to
│  └─ ai-service/     FastAPI: ingestion, retrieval, generation (async)
├─ packages/
│  └─ contracts/      Shared TS types + Zod schemas (web ↔ gateway)
├─ data/
│  ├─ resume.json         Single source of truth for all content
│  ├─ resume.schema.json  JSON Schema for the above
│  └─ resume.example.json Fully worked example of every field
├─ infra/
│  ├─ caddy/          Caddyfile (automatic HTTPS, reverse proxy)
│  └─ mongo/          Mongo collections, validators and indexes
├─ docs/              Architecture, HLD, LLD, ADR log
├─ scripts/           Dev/ops helper scripts (incl. content validation)
├─ .github/workflows/ CI and CD pipelines
├─ compose.yaml       Base Compose stack
├─ compose.dev.yaml   Local dev overrides (hot reload, exposed ports)
└─ compose.prod.yaml  Production overrides (GHCR images, Caddy, no host ports)
```

---

## Prerequisites

| Tool   | Version | Notes                                              |
| ------ | ------- | -------------------------------------------------- |
| Node   | 24.x    | `nvm use` (see `.nvmrc`)                           |
| npm    | ≥ 10    | workspaces — no pnpm/yarn needed                   |
| Python | 3.12    | managed by `uv`, pinned per service                |
| uv     | ≥ 0.5   | `curl -LsSf https://astral.sh/uv/install.sh \| sh` |
| Docker | ≥ 24    | with Compose v2                                    |

---

## Quick start

```bash
cp .env.example .env     # then fill in the secrets
make install             # install JS + Python dependencies
make up                  # start the full stack with hot reload
make schema              # provision Mongo collections + the Qdrant collection
make smoke               # prove both stores behave
```

| URL                             | What                    |
| ------------------------------- | ----------------------- |
| http://localhost:5173           | Web app                 |
| http://localhost:3000/health    | Gateway health          |
| http://localhost:8000/docs      | AI service OpenAPI docs |
| http://localhost:6333/dashboard | Qdrant dashboard        |
| mongodb://localhost:27017       | MongoDB                 |

Run `make help` for every available target.

---

## Conventions

- **Commits** — [Conventional Commits](https://www.conventionalcommits.org/),
  enforced by commitlint. Scopes: `web`, `gateway`, `ai`, `contracts`, `infra`,
  `ci`, `data`, `docs`, `deps`, `repo`.
- **Branches** — `feat/…`, `fix/…`, `chore/…`, `docs/…`; `main` is protected.
- **TypeScript** — strict mode, ESLint 9 flat config, Prettier.
- **Python** — Ruff (lint + format), mypy strict, pytest.
- **Secrets** — never committed. Local in `.env`; production in a `.env` on the VM;
  CI in GitHub Secrets.
