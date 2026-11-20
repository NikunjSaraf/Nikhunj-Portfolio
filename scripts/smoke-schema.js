/* =============================================================================
 * Mongo schema smoke test. Proves the collections and validators behave before
 * any application code is written against them.
 *
 * Retrieval is NOT tested here — it lives in Qdrant (ADR-0005). See
 * scripts/smoke-qdrant.py for the retrieval half.
 *
 *   scripts/smoke-schema.sh
 *
 * Writes throwaway documents into the configured database and deletes them at
 * the end. Do not point this at production.
 * ========================================================================== */

const DB_NAME = process.env.MONGO_DB || 'portfolio';
const DIM = parseInt(process.env.EMBEDDING_DIMENSIONS || '384', 10);

db = db.getSiblingDB(DB_NAME);

let pass = 0;
let fail = 0;

function ok(name) {
  print(`  ok    ${name}`);
  pass++;
}
function bad(name, detail) {
  print(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`);
  fail++;
}
function expectThrows(name, fn, expectInMessage) {
  try {
    fn();
    bad(name, 'expected a validation error, write succeeded');
  } catch (e) {
    if (expectInMessage && !String(e.message).includes(expectInMessage)) {
      bad(name, `wrong error: ${e.message}`);
    } else {
      ok(name);
    }
  }
}

/** Deterministic unit-ish vector, biased toward one axis so hits are orderable. */
function vec(axis) {
  const v = new Array(DIM).fill(0.01);
  v[axis] = 1.0;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
}

const RUN = 'smoke-run';
const now = new Date();

function chunk(id, section, axis, text, metadata) {
  return {
    chunkId: id,
    sourceId: id.split('#')[0].split('.').slice(1).join('.'),
    section: section,
    ordinal: NumberInt(0),
    text: text,
    tokenCount: NumberInt(text.split(' ').length),
    embedding: vec(axis),
    embeddingModel: 'smoke/test-model',
    embeddingDim: NumberInt(DIM),
    contentHash: 'sha256:' + id,
    metadata: Object.assign({ title: 'Smoke ' + id, isCurated: false }, metadata || {}),
    resumeVersion: NumberInt(1),
    ingestRunId: RUN,
    ingestedAt: now,
    updatedAt: now,
  };
}

print(`\n── schema smoke test on "${DB_NAME}" (dim ${DIM}) ──\n`);

// ---------------------------------------------------------------------------
print('validators: chunks');
// ---------------------------------------------------------------------------
db.chunks.deleteMany({ ingestRunId: RUN });

try {
  db.chunks.insertMany([
    chunk(
      'experience.northwind#0',
      'experience',
      0,
      'Experience — Senior Backend Engineer at Northwind Labs. Built async retrieval over MongoDB Atlas Vector Search with FastAPI.',
      {
        subtitle: '2024-03 – present',
        skills: ['python', 'fastapi', 'mongodb'],
        dateStart: '2024-03',
        dateEnd: null,
      },
    ),
    chunk(
      'project.ai-portfolio#0',
      'project',
      1,
      'Project — AI Portfolio. A React and Three.js frontend with a NestJS gateway and a Python RAG service running on Kubernetes.',
      { skills: ['react', 'typescript'], tags: ['showcase'] },
    ),
    chunk('faq.what-are-you-looking-for#0', 'faq', 2, 'Q: What kind of role are you looking for?', {
      isCurated: true,
      curatedAnswer: 'Backend or AI-platform work where I own a system end to end.',
      tags: ['hiring'],
    }),
  ]);
  ok('insert 3 valid chunks');
} catch (e) {
  bad('insert 3 valid chunks', e.message);
}

expectThrows(
  'reject embedding of wrong dimension',
  function () {
    const c = chunk('experience.bad-dim#0', 'experience', 0, 'too short a vector');
    c.embedding = c.embedding.slice(0, DIM - 1);
    db.chunks.insertOne(c);
  },
  'validation',
);

expectThrows(
  'reject unknown section value',
  function () {
    const c = chunk('experience.bad-section#0', 'hobbies', 0, 'not a real section');
    db.chunks.insertOne(c);
  },
  'validation',
);

expectThrows(
  'reject undeclared top-level field',
  function () {
    const c = chunk('experience.extra-field#0', 'experience', 0, 'has a stray field');
    c.notInTheSchema = true;
    db.chunks.insertOne(c);
  },
  'validation',
);

expectThrows(
  'reject missing contentHash',
  function () {
    const c = chunk('experience.no-hash#0', 'experience', 0, 'no hash');
    delete c.contentHash;
    db.chunks.insertOne(c);
  },
  'validation',
);

expectThrows(
  'reject duplicate chunkId (unique index)',
  function () {
    db.chunks.insertOne(chunk('experience.northwind#0', 'experience', 0, 'duplicate id'));
  },
  'duplicate key',
);

// ---------------------------------------------------------------------------
print('\nvalidators: conversations');
// ---------------------------------------------------------------------------
db.conversations.deleteMany({ sessionId: /^smoke-/ });

try {
  db.conversations.insertOne({
    sessionId: 'smoke-session-1',
    startedAt: now,
    lastMessageAt: now,
    expiresAt: new Date(now.getTime() + 90 * 86400 * 1000),
    ipHash: 'sha256:deadbeef',
    userAgentFamily: 'Chrome',
    turns: [
      { role: 'user', text: 'What did he do at Northwind?', at: now },
      {
        role: 'assistant',
        text: 'He owned the document-intelligence service.',
        at: now,
        tier: 'llm',
        citations: ['experience.northwind#0'],
        latencyMs: NumberInt(820),
        model: 'gpt-4o-mini',
        feedback: null,
      },
    ],
    turnCount: NumberInt(2),
    flags: { injectionSuspected: false, rateLimited: false },
  });
  ok('insert valid conversation with embedded turns');
} catch (e) {
  bad('insert valid conversation with embedded turns', e.message);
}

expectThrows(
  'reject unknown answer tier',
  function () {
    db.conversations.insertOne({
      sessionId: 'smoke-session-bad-tier',
      startedAt: now,
      lastMessageAt: now,
      expiresAt: now,
      turns: [{ role: 'assistant', text: 'x', at: now, tier: 'magic' }],
      turnCount: NumberInt(1),
    });
  },
  'validation',
);

expectThrows(
  'reject more than 50 turns (unbounded growth guard)',
  function () {
    const turns = [];
    for (let i = 0; i < 51; i++) turns.push({ role: 'user', text: 't' + i, at: now });
    db.conversations.insertOne({
      sessionId: 'smoke-session-too-long',
      startedAt: now,
      lastMessageAt: now,
      expiresAt: now,
      turns: turns,
      turnCount: NumberInt(51),
    });
  },
  'validation',
);

const ttl = db.conversations.getIndexes().filter((i) => 'expireAfterSeconds' in i);
if (ttl.length === 1 && ttl[0].expireAfterSeconds === 0 && ttl[0].key.expiresAt === 1) {
  ok('TTL index present on expiresAt with expireAfterSeconds 0');
} else {
  bad('TTL index present on expiresAt with expireAfterSeconds 0', JSON.stringify(ttl));
}

// ---------------------------------------------------------------------------
print('\nstale sweep (ADR-0004 step 7)');
// ---------------------------------------------------------------------------
db.chunks.insertOne(
  chunk(
    'experience.departed-role#0',
    'experience',
    3,
    'A role that was later removed from the resume.',
  ),
);
const before = db.chunks.countDocuments({ ingestRunId: { $in: [RUN, 'smoke-run-2'] } });
db.chunks.updateMany(
  { chunkId: { $ne: 'experience.departed-role#0' }, ingestRunId: RUN },
  { $set: { ingestRunId: 'smoke-run-2' } },
);
const swept = db.chunks.deleteMany({
  ingestRunId: { $ne: 'smoke-run-2' },
  chunkId: /^(experience|project|faq)\./,
});
const after = db.chunks.countDocuments({ ingestRunId: 'smoke-run-2' });

if (swept.deletedCount === 1 && after === before - 1) {
  ok('stale sweep removes exactly the chunk not touched by the current run');
} else {
  bad(
    'stale sweep removes exactly the chunk not touched by the current run',
    `deleted=${swept.deletedCount} before=${before} after=${after}`,
  );
}

// ---------------------------------------------------------------------------
print('\ncleanup');
// ---------------------------------------------------------------------------
const d1 = db.chunks.deleteMany({ ingestRunId: { $in: [RUN, 'smoke-run-2'] } });
const d2 = db.conversations.deleteMany({ sessionId: /^smoke-/ });
ok(`removed ${d1.deletedCount} chunk(s) and ${d2.deletedCount} conversation(s)`);

// ---------------------------------------------------------------------------
print(`\n${fail === 0 ? '✓' : '✗'} ${pass} passed, ${fail} failed\n`);
quit(fail === 0 ? 0 : 1);
