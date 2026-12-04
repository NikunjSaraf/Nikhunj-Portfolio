#!/usr/bin/env node
/**
 * A stand-in for the FastAPI service, in ~150 lines of dependency-free Node.
 *
 *     node apps/gateway/test/fake-ai.mjs            # port 8000
 *     FAKE_AI_PORT=8001 node .../fake-ai.mjs
 *
 * It exists for two reasons.
 *
 * ONE: the gateway's relay cannot be built or tested without something on the
 * other end emitting a real SSE stream. Waiting for the Python service means
 * writing the hardest part of the gateway blind, then debugging two unproven
 * systems against each other.
 *
 * TWO — and this is the part that outlives the test — it is the EXECUTABLE
 * SPECIFICATION of what the real AI service must do. Everything below is a
 * contract the FastAPI implementation has to honour:
 *
 *   POST /chat
 *     header  x-internal-key: <INTERNAL_API_KEY>   → 401 without it
 *     body    { "message": string, "sessionId": uuid }
 *     returns text/event-stream, frames separated by a blank line:
 *
 *       event: sources
 *       data: {"tier":"llm","citations":[...]}
 *
 *       event: token
 *       data: {"text":"some "}
 *
 *       event: done
 *       data: {"tier":"llm","answer":"...","citations":[...],"latencyMs":123}
 *
 *     on failure, instead of `done`:
 *
 *       event: error
 *       data: {"message":"safe to show","code":"unavailable"}
 *
 *   GET /health → 200 {"status":"ok"}   (compose waits on this)
 *
 * Event names and payload shapes come from `ChatEvent` and the *Event
 * interfaces in @portfolio/contracts. They are not invented here.
 *
 * ---------------------------------------------------------------------------
 * Test scenarios
 *
 * The gateway validates its request body strictly, so a test cannot smuggle a
 * `scenario` field through it. Instead the behaviour is chosen by a marker in
 * the message text, which survives the whole path browser → gateway → here:
 *
 *   DIE_MIDSTREAM   emit two tokens, then destroy the socket with no terminal
 *                   event. Proves the gateway invents its own `error` rather
 *                   than leaving the browser on a spinner forever.
 *   SEND_ERROR      emit a proper `error` event instead of `done`.
 *   SLOW_START      wait 20s before the first frame. Proves the heartbeat
 *                   keeps the connection alive and the UI shows "searching".
 *   FAIL_500        return 500 with a JSON body and no stream at all.
 *   SPLIT_FRAMES    write each frame in two halves with a gap, so a frame
 *                   lands across two chunks. This is the one that catches a
 *                   relay parsing per-chunk instead of on the blank line.
 * ---------------------------------------------------------------------------
 */

import { createServer } from 'node:http';

const PORT = Number(process.env.FAKE_AI_PORT ?? 8000);
const EXPECTED_KEY = process.env.INTERNAL_API_KEY ?? '';

/** Stand-in citations, shaped like the real `Citation` from contracts. */
const CITATIONS = [
  {
    chunkId: 'experience.be-the-bank#0',
    sourceId: 'be-the-bank',
    section: 'experience',
    title: 'Experience — Software Engineer at Be The Bank',
    anchor: 'experience-be-the-bank',
    text: 'Backend and mobile engineering for MAZAL and COFU…',
    score: 0.91,
  },
  {
    chunkId: 'profile.profile#0',
    sourceId: 'profile',
    section: 'profile',
    title: 'About Nikhunj Saraf',
    anchor: 'about',
    text: 'Software engineer with six years of experience…',
    score: 0.78,
  },
];

const ANSWER =
  'He is a software engineer with six years of experience across fintech, ' +
  'banking and healthcare. Most recently he has been building C# backend ' +
  'services and NestJS APIs at Be The Bank, including payment automation ' +
  'that has to satisfy regulatory requirements.';

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const readBody = (req) =>
  new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    });
  });

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  if (req.method !== 'POST' || !req.url?.startsWith('/chat')) {
    res.writeHead(404).end();
    return;
  }

  // The shared secret. The real service MUST do this too — it is the only
  // thing stopping anything else on the backend network from calling it.
  if (EXPECTED_KEY && req.headers['x-internal-key'] !== EXPECTED_KEY) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'bad or missing x-internal-key' }));
    console.log('  ✖ 401 — key missing or wrong');
    return;
  }

  const body = await readBody(req);
  const message = String(body.message ?? '');
  console.log(`  → ${JSON.stringify(message.slice(0, 60))}`);

  if (message.includes('FAIL_500')) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'simulated upstream failure' }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });

  // Proves the gateway aborts upstream when the browser goes away. Without
  // that, every abandoned chat leaks a connection here and, in the real
  // service, an in-flight generation that still costs money.
  let clientGone = false;
  // On `res`, not `req`. The request stream has already ended by this point —
  // readBody() consumed it — so a 'close' listener on req is registered after
  // the event it is waiting for and never fires. `res` closes when the
  // connection does, which is the actual signal for "the caller went away".
  // writableFinished distinguishes a normal end from an abort.
  res.on('close', () => {
    if (res.writableFinished) return;
    clientGone = true;
    console.log('  ⚠ client disconnected — upstream request aborted');
  });

  const write = (text) => {
    if (clientGone || res.writableEnded) return false;
    res.write(text);
    return true;
  };

  if (message.includes('SLOW_START')) await sleep(20_000);
  if (clientGone) return;

  const split = message.includes('SPLIT_FRAMES');
  const emit = async (event, data) => {
    const text = frame(event, data);
    if (!split) return write(text);
    // Deliberately cut mid-JSON so the halves are not independently valid.
    const at = Math.floor(text.length / 2);
    write(text.slice(0, at));
    await sleep(40);
    return write(text.slice(at));
  };

  await emit('sources', { tier: 'llm', citations: CITATIONS });

  const words = ANSWER.match(/\S+\s*/g) ?? [];
  const started = Date.now();

  for (const [i, word] of words.entries()) {
    if (clientGone) return;

    if (message.includes('DIE_MIDSTREAM') && i === 2) {
      console.log('  ✖ destroying the socket mid-stream, no terminal event');
      res.destroy();
      return;
    }

    if (message.includes('END_EARLY') && i === 2) {
      // Ends the response CLEANLY, with no `done` and no `error`. Distinct
      // from DIE_MIDSTREAM: nothing throws on the reader, the stream just
      // stops. Only the relay's own terminal guarantee catches this.
      console.log('  ✖ ending cleanly with no terminal event');
      res.end();
      return;
    }

    if (message.includes('SEND_ERROR') && i === 2) {
      await emit('error', { message: 'The assistant is unavailable right now.', code: 'unavailable' });
      res.end();
      return;
    }

    await emit('token', { text: word });
    await sleep(18);
  }

  await emit('done', {
    tier: 'llm',
    answer: ANSWER,
    citations: CITATIONS,
    latencyMs: Date.now() - started,
    model: 'fake-ai',
  });
  res.end();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake-ai listening on http://127.0.0.1:${PORT}`);
  console.log(`  auth: ${EXPECTED_KEY ? 'x-internal-key required' : 'OPEN (no INTERNAL_API_KEY set)'}`);
  console.log('  markers: DIE_MIDSTREAM END_EARLY SEND_ERROR SLOW_START FAIL_500 SPLIT_FRAMES');
});
