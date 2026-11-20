# ADR-0001: Monorepo with npm workspaces, `apps/` + `packages/` layout

- **Status:** accepted
- **Date:** 2026-11-20
- **Deciders:** Nikhunj Saraf

## Context

Three deployable units (React web app, NestJS gateway, FastAPI AI service) plus
shared request/response types, and one `data/resume.json` whose change must
trigger both a frontend rebuild and a re-ingestion. A single repository makes
that trigger trivial and keeps the API contract in one place.

Polyrepo would force either a published npm package or duplicated types between
the web app and the gateway, and would make "resume changed → redeploy site +
re-ingest" a cross-repo dance.

## Decision

One monorepo:

- `apps/*` — deployable units: `web`, `gateway`, `ai-service`.
- `packages/*` — shared libraries, starting with `contracts` (TS types + Zod).
- `data/resume.json` — single source of truth for all content.
- `infra/` — Caddy, Mongo init. `docs/` — design docs and ADRs.

JavaScript dependencies are managed by **npm workspaces**. Python is a separate
project under `apps/ai-service` managed by **uv** with its own lockfile; it is
deliberately not wired into the JS workspace.

## Alternatives considered

| Option                                | Why rejected                                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pnpm workspaces                       | Technically the better monorepo manager, but it could not be installed on the dev machine (no write access to `/usr/local`). npm workspaces covers every need here. |
| Nx / Turborepo                        | Task orchestration and remote caching solve a problem three packages do not have. Revisit if the build graph grows.                                                 |
| Polyrepo                              | Duplicated API types and a cross-repo resume-change trigger.                                                                                                        |
| Flat `frontend/ gateway/ ai-service/` | Works, but `apps/` + `packages/` is the conventional split and makes "deployable" vs "library" obvious.                                                             |

## Consequences

- Positive: one PR can change the contract, both consumers and the docs together.
- Positive: path filters in CI keep a web change from rebuilding the Python image.
- Negative: npm workspaces hoists loosely, so an undeclared dependency can still
  resolve. Mitigated by per-package `package.json` discipline and CI installing
  from the lockfile with `npm ci`.
- Revisit if: a fourth or fifth app appears, or CI build times get painful —
  then Turborepo, and pnpm once it can be installed.
