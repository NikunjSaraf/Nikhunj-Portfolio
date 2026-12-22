# 07 — Deployment

> **Status: the pipeline is built, the host is not.** Images publish to GHCR
> from CI. Nothing is deployed, because no server exists yet. Everything below
> step 2 is written from the compose files and has **not** been executed end to
> end — treat it as the plan, not a transcript.

## The shape of it

```
GitHub Pages            Oracle Cloud ARM VM
┌──────────────┐        ┌─────────────────────────────────────────┐
│ apps/web     │  HTTPS │ caddy ──> gateway ──> ai-service        │
│ (static)     │ ──────>│   :443     :3000       :8000            │
└──────────────┘        │                     ├─> qdrant :6333    │
  deploy-pages.yml      │                     └─> mongo  :27017   │
                        └─────────────────────────────────────────┘
                          pulls images, builds nothing
```

The frontend is already automated and live. The box below it is the gap.

## Why ARM, and why the images are ARM-only

Oracle Cloud's Always Free tier includes an Ampere A1 instance — 4 OCPU and
24 GB RAM, which is far more than this stack needs and costs nothing. It is
`linux/arm64`. `release.yml` therefore builds arm64 only; adding amd64 would
double every release to publish an image nothing pulls.

The cost of that choice: GitHub's runners are x86, so arm64 builds run under
QEMU emulation and take minutes rather than seconds. Acceptable, because it
only happens on a tag. The alternative — a self-hosted ARM runner — is more
infrastructure than this project earns.

## 1. Publish the images

```
git tag v0.1.0 && git push origin v0.1.0
```

`release.yml` builds both `runtime` targets and pushes:

|                                            |                                    |
| ------------------------------------------ | ---------------------------------- |
| `ghcr.io/nikunjsaraf/portfolio-ai-service` | `:0.1.0` `:0.1` `:latest` `:sha-…` |
| `ghcr.io/nikunjsaraf/portfolio-gateway`    | same                               |

`latest` moves only on a `v*` tag. A manual `workflow_dispatch` run publishes
`:edge` instead, so pressing the button cannot become what production pulls on
its next restart.

Both packages are already **public**: verified by inspecting the manifest with
no credentials in `~/.docker/config.json`, so the VM needs no pull token.

Verified on GitHub's runners via a manual `workflow_dispatch` run, which
published `:edge` and `:sha-…` and — correctly — no `:latest`. The manifest is
`linux/arm64` as intended.

## 2. The host

Provision the Ampere instance, then point DNS at it:

```
api.<your-domain>   A   <the VM's public IP>
```

Caddy needs a real name resolving to the box **before** it starts — Let's
Encrypt validates over HTTP, so there is no way to get a certificate for an IP.
This is the step with a real lead time: DNS propagation, not minutes of work.

Open only 80 and 443 in both the OCI security list _and_ the VM's own
firewall. Oracle images ship with iptables rules that silently drop traffic the
security list allows — a port open in one and not the other looks exactly like
a broken app.

Nothing else is exposed. Mongo and Qdrant have no published ports in
`compose.prod.yaml`; they are reachable only on the compose network.

## 3. The VM's `.env`

```
API_DOMAIN=api.<your-domain>
ACME_EMAIL=<a real address, so Let's Encrypt can warn before expiry>
CORS_ORIGINS=https://nikunjsaraf.github.io
IMAGE_TAG=0.1.0
```

`CORS_ORIGINS` is the one to get right: it is what the gateway allows through
CORS. Set it wrong and the browser blocks every request while the server logs
look perfectly healthy.

> **Note — `WEB_ORIGIN` is currently dead.** `compose.prod.yaml` passes it into
> the Caddy container and the Caddyfile's header comment claims to use it, but
> no directive in the Caddyfile references it. Setting it does nothing today.
> Either wire it up (edge-level origin checking) or drop it from both files;
> leaving it looks like working configuration and is not.

Then the secrets, none of which may keep their example values:
`INTERNAL_API_KEY` (32+ chars, shared by gateway and AI service),
`MONGO_ROOT_USERNAME` / `MONGO_ROOT_PASSWORD`, `QDRANT_API_KEY`, and
`OPENAI_API_KEY` if you want the `llm` tier — without it the service still
answers from the `curated` and `retrieval` tiers.

## 4. Ship it

```
docker compose -f compose.yaml -f compose.prod.yaml up -d
```

Then ingest, which must happen **on the VM** — the collection lives in that
Qdrant, and an empty index means every answer degrades to a refusal:

```
docker compose -f compose.yaml -f compose.prod.yaml run --rm ingest
```

Verify from your own machine, not the box:

```
curl https://api.<your-domain>/health
curl -X POST https://api.<your-domain>/api/chat -H 'content-type: application/json' \
  -d '{"question":"Where does he work?","visitorId":"<uuid>"}'
```

## 5. Point the site at it

```
gh variable set VITE_API_BASE_URL --body https://api.<your-domain>
```

Then re-run `deploy-pages.yml`. Until this is set the published site falls back
to its built-in mock chat: `IS_MOCK` is `API_BASE_URL === ''`. That fallback is
deliberate — a site with no backend still demos — but it means **the live site
is not exercising any of this** until the variable exists.

Set it only once `/api/chat` actually answers. Pointing the site at a dead
domain replaces a working mock with real network errors.

## Alternative: Render + managed databases (no card)

Oracle's signup rejects some cards at the address check, which is a hard stop
rather than something to debug. This path needs no card at all, at the cost of
cold starts.

### The split

```
MongoDB Atlas M0    free    system of record
Qdrant Cloud        free    derived index
Render (free)       free    gateway + ai-service, both stateless
```

Free Render services **cannot attach a persistent disk**, so the databases
cannot live there — that is what forces the split, and it happens to match
ADR-0005.

### Order matters

Create the databases **first**. Both services need their connection strings at
boot, and the gateway validates them, so a service created before them just
fails to start.

1. **Atlas M0** — create a free cluster, a database user, and allow access from
   anywhere (`0.0.0.0/0`). Render's free tier has no static outbound IP to
   allowlist. Copy the `mongodb+srv://…` string.
2. **Qdrant Cloud** — create a free cluster. Copy the URL and the API key.
3. **Render** → New → Blueprint, point it at this repo. It reads `render.yaml`
   and creates both services.
4. Fill the secrets it asks for. `INTERNAL_API_KEY` must be **identical** on
   both services or every call between them is a 401.
5. Once the AI service is live, copy its `https://….onrender.com` URL into the
   gateway's `AI_SERVICE_URL`.

### Ingest runs from your laptop

Free Render has no shell and no one-off jobs, so there is nowhere to run it.
It does not matter: Atlas and Qdrant Cloud are reachable from anywhere, so
point a local ingest at them.

```
MONGODB_URI='mongodb+srv://…' QDRANT_URL='https://…' QDRANT_API_KEY='…' \
  uv run ingest
```

Run it from `apps/ai-service`. The data lands in the same cloud databases the
deployed services read.

### What this costs you

**Cold starts.** Free services sleep after 15 minutes idle. The embedding
models are baked into the image now, so a wake is a process start rather than
an 87MB download — but the first question after a quiet spell is still slow.

**Headroom.** The AI service needs roughly 450MB, of which 316MB is the two
embedding models (measured). The free instance cap is 512MB. It fits, without
much room.

**Quota.** 750 instance-hours a month across the account. Two services running
continuously would need about 1,460, so the sleep is not optional here — it is
what keeps you inside the allowance.

## Known gaps

- **The answer cache is not invalidated on re-ingest.** `ANSWER_CACHE_TTL_SECONDS`
  defaults to 3600, keyed on question text, so for up to an hour after an
  ingest the gateway serves pre-ingest answers. This bit us repeatedly in local
  testing. Restart the gateway after ingesting, or accept the hour.
- **No rollback.** `IMAGE_TAG` makes one possible by hand — set the previous
  version and `up -d` again — but nothing automates it, and nothing health-checks
  a deploy before it takes traffic.
- **No backups.** Mongo is the system of record (it holds the embeddings, so
  Qdrant is rebuildable without paying for embedding again — ADR-0005). That
  property is worthless without a dump somewhere off the box.
- **`make eval` and `make probe` are not in CI**, because they need a live
  Qdrant and Mongo with data ingested. They remain local gates. Run them before
  tagging, not after.
