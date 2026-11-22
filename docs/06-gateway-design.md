# 06 — Gateway design (NestJS)

> The spec you write the code against. I design, you implement; where a
> decision is mine I say why, and you should push back if the reasoning does
> not hold. Companion to [`04-data-model.md`](./04-data-model.md) and
> [`05-evaluation.md`](./05-evaluation.md).

## 1. What the gateway is for

One sentence: **it is the only thing the browser is allowed to talk to, and its
job is to make sure the AI service never has to defend itself.**

It owns four concerns, and nothing else:

| Concern           | Why it is here and not in the AI service                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Abuse control** | Rate limiting must happen before any token is spent. Inside the AI service it would already be too late — the request got in. |
| **Input guards**  | Length caps and shape validation are cheap and belong at the edge.                                                            |
| **Caching**       | A repeated question should never reach the model. This is the single biggest lever on your OpenAI bill.                       |
| **SSE relay**     | Long-lived streaming connections are what Node is good at and what Python async is merely adequate at (ADR-0002).             |

### What it must NOT do

**No retrieval knowledge.** The gateway must not know what a chunk is, what a
tier is, or how an answer was produced. It relays. The moment it starts
inspecting answers you have two systems that must agree about retrieval, and
they will drift.

**No prompt construction.** That lives entirely in the AI service.

**No business logic.** If you find yourself writing an `if` about the _content_
of an answer, it belongs on the other side of the network boundary.

The test: _could the AI service change its retrieval strategy completely
without the gateway changing?_ If not, something leaked across.

---

## 2. Project layout

```
apps/gateway/
├── package.json              name: @portfolio/gateway
├── tsconfig.json             extends ../../tsconfig.base.json
├── nest-cli.json
└── src/
    ├── main.ts               bootstrap, security middleware, graceful shutdown
    ├── app.module.ts         wires the modules below
    │
    ├── config/
    │   ├── config.schema.ts  zod schema for every env var
    │   └── config.module.ts  validates ON BOOT, exports a typed service
    │
    ├── health/
    │   ├── health.controller.ts    GET /health
    │   └── health.module.ts
    │
    ├── chat/
    │   ├── chat.controller.ts      POST /api/chat  (SSE)
    │   ├── chat.service.ts         relay + cache orchestration
    │   ├── ai-client.service.ts    the ONLY thing that talks to the AI service
    │   ├── dto/chat-request.dto.ts validation
    │   └── chat.module.ts
    │
    ├── cache/
    │   ├── answer-cache.service.ts in-memory LRU + TTL
    │   └── cache.module.ts
    │
    ├── telemetry/
    │   ├── visitor.service.ts      writes the `visitors` collection
    │   ├── visitor.controller.ts   POST /api/visit  (beacon)
    │   └── telemetry.module.ts
    │
    └── common/
        ├── filters/all-exceptions.filter.ts
        ├── interceptors/logging.interceptor.ts
        └── pipes/ (only if you need a custom one — you probably do not)
```

Six modules. If you find yourself adding a seventh, check it is not business
logic that belongs in Python.

---

## 3. Configuration

**Validate every environment variable at boot, and refuse to start if one is
missing or malformed.** A gateway that boots with `INTERNAL_API_KEY` undefined
will happily send unauthenticated requests to the AI service and you will not
find out until something is wrong in production.

Use `zod` with Nest's `ConfigModule.forRoot({ validate })`. The keys are already
fixed by `compose.yaml` — do not rename them:

```
NODE_ENV                 'development' | 'production' | 'test'
LOG_LEVEL                'debug' | 'info' | 'warn' | 'error'
GATEWAY_PORT             number, default 3000
CORS_ORIGINS             comma-separated list → string[]
AI_SERVICE_URL           url
INTERNAL_API_KEY         string, min 32 — REFUSE the placeholder value
RATE_LIMIT_TTL_SECONDS   number
RATE_LIMIT_MAX_REQUESTS  number
MAX_QUESTION_LENGTH      number, must equal CHAT_LIMITS.maxMessageChars
MONGODB_URI              string (see §9)
ANSWER_CACHE_MAX         number, default 500
ANSWER_CACHE_TTL_SECONDS number, default 3600
AI_REQUEST_TIMEOUT_MS    number, default 120000
```

Two checks worth writing explicitly, because both fail silently otherwise:

- **Reject `INTERNAL_API_KEY=change-me-openssl-rand-hex-32`.** The placeholder
  is in `.env.example` and deploying it would mean the shared secret is public
  in the repository.
- **Assert `MAX_QUESTION_LENGTH === CHAT_LIMITS.maxMessageChars`** from
  `@portfolio/contracts`. The browser shows a character counter from that
  constant; if the two drift, a visitor watches a valid counter and gets a 400.

---

## 4. Endpoints

Caddy only forwards `/health` and `/api/*` (see `infra/caddy/Caddyfile`).
Anything else is a 404 before it reaches you, so do not add routes outside
those prefixes expecting them to be reachable.

### `GET /health`

Returns 200 with a tiny body. **Must not touch Mongo or the AI service.**

This is what the Docker healthcheck and the CD pipeline call. If it depends on
downstream services, a slow Mongo makes the orchestrator kill a gateway that
was working fine — a liveness probe that fails for someone else's reasons
causes the outage it was meant to detect.

If you want dependency status, add `GET /health/ready` separately and leave
`/health` as pure liveness.

### `POST /api/chat` → `text/event-stream`

The main event. Body is `ChatRequest` from `@portfolio/contracts`.

Events relayed, verbatim, from the AI service — names are in `ChatEvent`:

```
event: sources     { tier, citations[] }      retrieval finished
event: token       { text }                   one chunk of answer
event: done        { tier, answer, citations, latencyMs, model? }
event: error       { message, code? }         terminal failure
```

### `POST /api/visit`

Visitor telemetry beacon. See §9. Returns `204`, always, immediately.

---

## 5. The SSE relay — read this twice

This is the part with the most ways to be subtly wrong. Every item below is a
bug that does not raise an error.

### 5.1 Do not use `@Sse()`

Nest's `@Sse()` decorator wraps an `Observable<MessageEvent>` and is lovely for
events you generate. You are **relaying** a stream whose frames already exist,
and you need control over flushing, abort and the exact bytes.

Take `@Res()` and write to the response directly. Accept that you lose Nest's
response handling for this one route; it is the right trade.

```
res.writeHead(200, {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
});
res.flushHeaders();
```

`no-transform` and `X-Accel-Buffering: no` tell intermediaries not to buffer.
Caddy is already configured with `flush_interval -1`, but these headers cost
nothing and protect you if a proxy is ever added in front.

### 5.2 Compression WILL break this

If you add `compression()` middleware — and most Nest setups do — it buffers
the stream and the client sees nothing until the response ends. The whole point
of streaming disappears, and **nothing errors**. The chat just feels broken.

Exclude SSE explicitly:

```
app.use(compression({ filter: (req, res) =>
  res.getHeader('Content-Type') === 'text/event-stream'
    ? false
    : compression.filter(req, res) }));
```

### 5.3 Abort upstream when the client leaves

A visitor who closes the tab mid-answer must not leave you holding an open
request to the AI service. Without this you leak one upstream connection and
one in-flight generation per abandoned chat — and generations cost money.

```
const controller = new AbortController();
req.on('close', () => controller.abort());
```

Pass the signal to `fetch`. Node 24 has `fetch` built in; no axios needed.

### 5.4 Send a heartbeat

Idle connections get killed by intermediaries. Retrieval before the first
token can take a few seconds, which is long enough to look like a hang.

Send `: keep-alive\n\n` (an SSE comment — clients ignore it) every 15 seconds
while waiting. **Clear the interval in a `finally`.** A leaked interval on a
closed response throws on every tick, forever.

### 5.5 Parse frames on the boundary, not per chunk

An upstream chunk is not a frame. A frame can split across two chunks, and two
frames can arrive in one. Buffer and split on `\n\n`, keeping the remainder:

```
buffer += decoded;
const frames = buffer.split('\n\n');
buffer = frames.pop() ?? '';     // the tail may be incomplete
```

The web client already does exactly this — see
`apps/web/src/lib/chatClient.ts`. Same logic, both ends.

### 5.6 Always terminate the stream yourself

If the AI service dies mid-stream, the client is left hanging with a half
answer and no terminal event. Wrap the relay and, on any failure, emit your own
`error` event before closing. **The visitor must never be left with a spinner.**

This is the same principle as the three-tier degradation: a user should get a
worse answer, never an ambiguous one.

---

## 6. Guards, in execution order

Order matters. Each one should reject before the next does work.

```
1. helmet()                  security headers
2. CORS                      origin allowlist from CORS_ORIGINS
3. body size limit           app.use(json({ limit: '16kb' }))
4. rate limit                per IP, on the chat route only
5. DTO validation            ValidationPipe, whitelist + forbidNonWhitelisted
6. → handler
```

**Rate limiting.** `@nestjs/throttler`, per IP, applied to `/api/chat` only —
not `/health` (the CD pipeline polls it) and not `/api/visit` (a beacon that
fires several times a visit).

Behind Caddy, `req.ip` is the proxy unless you trust the forwarded header.
Caddy already sets `X-Real-IP` (see the Caddyfile), so set
`app.set('trust proxy', 1)`. Get this wrong and **every visitor shares one
rate-limit bucket** — the first person to ask three questions locks out the
world. It will work perfectly in local development.

**Body size.** 16kb is generous for a 500-character question and stops someone
posting a megabyte of JSON for you to parse.

**Validation.** `whitelist: true` strips unknown properties;
`forbidNonWhitelisted: true` rejects them outright. Prefer the second — silent
stripping hides client bugs.

---

## 7. Caching

An in-memory LRU with TTL. Not Redis: one gateway instance, a small corpus, and
a cache that empties on restart is fine when the thing it protects is an
idempotent read.

**Key:** a hash of the normalised question — lowercased, whitespace collapsed,
trailing punctuation trimmed. Not the raw string, or `"What projects?"` and
`"what projects"` are two entries.

**Do not key on session.** Answers are not personalised; keying per session
would make the cache almost always miss, which is the same as not having one.

**Only cache `tier: 'llm'` and `tier: 'curated'`.** Never cache a `refusal` —
refusals are cheap to recompute and caching one risks serving it to a question
that deserved an answer.

### Replay a cached answer as a stream

The temptation is to return a cached answer instantly as one `done` event. It
is faster, and it is wrong: the UI renders streaming text with a caret, and an
answer that appears instantly looks like a _different kind_ of answer. A
visitor should not be able to tell whether they were the first to ask.

Replay it token by token on a timer, ~10ms per word. You are spending latency
you do not have to — buying consistency with it.

---

## 8. Errors

**Never let an internal error reach the browser.** `ErrorEvent.message` in the
contract is documented as safe to render, which means you must make it so.

A global exception filter maps everything to a safe shape:

| Cause                     | `code`         | Message the visitor sees                          |
| ------------------------- | -------------- | ------------------------------------------------- |
| Rate limited              | `rate_limited` | "Too many questions just now — give it a moment." |
| Question too long         | `too_long`     | "That question is a bit long — try trimming it."  |
| Malformed body            | `bad_request`  | "Something was wrong with that request."          |
| AI service down / timeout | `unavailable`  | "The assistant is unavailable right now."         |
| Anything else             | `unavailable`  | Same as above.                                    |

Log the real error with a correlation id; return the id to the client only in
development. A stack trace in a browser is an invitation.

---

## 9. Visitor telemetry

The `visitors` collection already exists in `infra/mongo/init/01-indexes.js`
with its validator and five indexes. Read it before you write this — the schema
is the contract and the database will reject anything that does not match.

**The gateway owns this collection** (see ADR-0007). It is the only service
that sees a request's origin, and country derivation is an edge concern, not an
AI one.

### Rules the code must enforce

- **Derive `country`, then drop the IP.** It must never be written, never
  logged. Caddy can pass a geo header, or use a local lookup — but the address
  does not survive the request.
- **Parse the user agent to a family and a device class, then drop it.** The
  full string is high-entropy and can re-identify someone.
- **Upsert on `sessionId`.** The browser sends the same id for the whole visit;
  you are updating one row, not appending rows.
- **Set `expiresAt` on insert** to now + 90 days. The TTL index does the rest.
- **Never block the response on the write.** Return `204` first, write after.
  Telemetry must not be able to slow down or break a visit.

### Endpoint

`POST /api/visit` with a partial visitor document. Called by the browser on
lens choice, card open, question asked, and on `visibilitychange` to capture
the exit. Use `navigator.sendBeacon` for the last one — a normal `fetch` is
cancelled when the page unloads.

**Validate hard.** This endpoint takes data from an untrusted client and writes
it to your database. Whitelist the fields, cap the array lengths (the validator
caps `questionsAsked` at 50; enforce it before Mongo does so you return a clean
error rather than a validation exception), and never trust a client-supplied
`country`.

---

## 10. Testing

Not exhaustive — the four things that would actually hurt:

1. **Config validation rejects the placeholder key.** One test, prevents a
   real incident.
2. **SSE frames split across chunk boundaries reassemble correctly.** Feed a
   frame split mid-JSON and assert one event comes out.
3. **Client disconnect aborts upstream.** Assert the AbortSignal fires.
4. **The exception filter leaks nothing.** Throw an error with a secret in the
   message; assert the response does not contain it.

Supertest for the HTTP surface. Mock the AI service with a tiny fake that emits
a known frame sequence — do not call the real one in tests.

---

## 11. Build order

Each step ends somewhere you can see it working. Do not move on from a step
that is not visibly working.

| #   | Step                                                        | Done when                                                       |
| --- | ----------------------------------------------------------- | --------------------------------------------------------------- |
| 1   | `package.json`, `tsconfig.json`, `nest-cli.json`, `main.ts` | `npm run start:dev -w @portfolio/gateway` boots                 |
| 2   | Config module with zod validation                           | Deleting a required env var stops the boot with a clear message |
| 3   | `GET /health`                                               | `curl localhost:3000/health` returns 200                        |
| 4   | Security middleware + CORS + rate limit                     | A 21st request in a minute gets a 429                           |
| 5   | DTO + validation on `POST /api/chat`                        | A 600-character question gets a 400                             |
| 6   | **A fake AI service** (see below)                           | It emits a scripted SSE sequence                                |
| 7   | The relay against the fake                                  | The real web app streams an answer through the gateway          |
| 8   | Cache                                                       | The second identical question does not reach the fake           |
| 9   | Exception filter                                            | Killing the fake mid-stream gives the browser a clean error     |
| 10  | Telemetry                                                   | A visit writes one `visitors` document                          |

### Step 6 is the one people skip

You need something on the other end before the real AI service exists. Write
~40 lines — a standalone Node script with `http.createServer` that emits
`sources`, a handful of `token` frames on a timer, then `done`.

It is worth more than it looks. It lets you test the relay deterministically,
it is what your tests mock anyway, and when the Python service arrives you
change one environment variable. Put it in `apps/gateway/test/fake-ai.mjs`.

### Then point the real frontend at it

```
# apps/web/.env.local
VITE_API_BASE_URL=http://localhost:3000
```

That switches the web app from its browser mock to the real transport with no
component changes — `apps/web/src/lib/chatClient.ts` already branches on it.
The moment that works, you have a real end-to-end slice: React → NestJS → a
streaming upstream.

---

## 12. One thing to check before you start

`compose.yaml` has `gateway.depends_on.ai-service.condition: service_healthy`.
Until the Python service exists, `make up` cannot start the gateway at all.

Run it with `npm run start:dev -w @portfolio/gateway` directly while you build,
and leave the compose dependency alone. It is correct for production and would
only have to be put back.
