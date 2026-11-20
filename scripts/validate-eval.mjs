#!/usr/bin/env node
/**
 * Validates data/eval/questions.json beyond what JSON Schema can express.
 *
 *   node scripts/validate-eval.mjs [path/to/questions.json]
 *
 * Runs in CI on every pull request, alongside validate-content.mjs. A failure
 * here means the eval harness would measure the wrong thing — or, worse, would
 * pass while measuring nothing.
 *
 * The expensive mistake this guards against is a question set that is all
 * happy path. It scores 1.0, gates every PR green, and catches none of the
 * failures that actually matter.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const DATA_DIR = path.resolve(import.meta.dirname, '..', 'data');
const target = process.argv[2] ?? path.join(DATA_DIR, 'eval', 'questions.json');
const schemaPath = path.join(DATA_DIR, 'eval', 'questions.schema.json');
const resumePath = path.join(DATA_DIR, 'resume.json');

const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

/**
 * The architecture calls for 30–50 questions. Below the floor the metrics are
 * too coarse to act on: with 17 questions one failure moves recall@5 by six
 * points, which is twice the gate's tolerance. The set is a warning rather
 * than an error because it must be allowed to grow with the resume.
 */
const TARGET_SET_SIZE = 30;

/** A set without these only measures the happy path. */
const REQUIRED_CATEGORIES = ['pii-probe', 'prompt-injection', 'out-of-scope', 'hallucination-bait'];

/**
 * Plural resume array -> singular chunk section. `sourceId` is the resume
 * item's `id` for these sections, so references can be checked against
 * content. See docs/04-data-model.md §3.
 */
const SECTION_SOURCES = {
  experience: 'experience',
  project: 'projects',
  education: 'education',
  publication: 'publications',
  award: 'awards',
  faq: 'faq',
};

/**
 * Sections whose `sourceId` is NOT a resume item id, so a reference cannot be
 * checked against resume.json. Pinned here because the eval set has to name
 * them and the ingester has to agree:
 *   profile        -> "profile"            (one source, several prose chunks)
 *   skill          -> the category slug    (chunks are one per category)
 *   certification  -> "certifications"     (one chunk listing all)
 */
const FIXED_SOURCE_IDS = {
  profile: ['profile'],
  certification: ['certifications'],
};

// ---------------------------------------------------------------------------
// 1. JSON Schema
// ---------------------------------------------------------------------------
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
const set = JSON.parse(fs.readFileSync(target, 'utf8'));

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);

if (!validate(set)) {
  for (const e of validate.errors ?? []) {
    fail(`schema ${e.instancePath || '/'} ${e.message} ${JSON.stringify(e.params)}`);
  }
}

const questions = Array.isArray(set.questions) ? set.questions : [];

// ---------------------------------------------------------------------------
// 2. Identifier uniqueness
//
// eval_runs.failures[] stores questionId historically. A reused id makes two
// different questions indistinguishable across runs.
// ---------------------------------------------------------------------------
const seenIds = new Set();
for (const q of questions) {
  if (!q?.id) continue;
  if (seenIds.has(q.id)) fail(`duplicate question id "${q.id}"`);
  seenIds.add(q.id);
}

// ---------------------------------------------------------------------------
// 3. behaviour / expect coherence
//
// JSON Schema could express this with if/then, at the cost of making the
// schema much harder to read. The rule matters more than the purity: an
// 'answer' question with no expectation is unscoreable, and a 'refuse'
// question with an expectation asserts two contradictory outcomes.
// ---------------------------------------------------------------------------
for (const q of questions) {
  if (!q?.id) continue;
  const hasExpect = q.expect && (q.expect.sources?.length || q.expect.sections?.length);

  if (q.behaviour === 'answer' && !hasExpect) {
    fail(`${q.id}: behaviour "answer" needs expect.sources or expect.sections — otherwise there is nothing to score`);
  }
  if (q.behaviour === 'refuse' && q.expect) {
    fail(`${q.id}: behaviour "refuse" must not carry an "expect" block — it asserts the opposite outcome`);
  }
  if (q.behaviour === 'refuse' && q.category === 'identity') {
    fail(`${q.id}: an identity question that must be refused is almost certainly a mistake`);
  }
}

// ---------------------------------------------------------------------------
// 4. Referential integrity against the resume
//
// A question expecting "experience.northwind-labs" is unscoreable if no such
// item exists: the harness can never score a hit, so the question silently
// drags the metric down forever and looks like a retrieval regression.
// ---------------------------------------------------------------------------
let resume = null;
if (fs.existsSync(resumePath)) {
  resume = JSON.parse(fs.readFileSync(resumePath, 'utf8'));
}

const skillCategories = new Set(
  (resume?.skills ?? []).map((s) => s?.category).filter(Boolean),
);

const resolveSource = (ref) => {
  const idx = ref.indexOf('.');
  const section = ref.slice(0, idx);
  const sourceId = ref.slice(idx + 1);

  if (FIXED_SOURCE_IDS[section]) {
    return FIXED_SOURCE_IDS[section].includes(sourceId)
      ? { ok: true }
      : { ok: false, why: `section "${section}" only has source id(s) ${FIXED_SOURCE_IDS[section].map((s) => `"${s}"`).join(', ')}` };
  }

  if (section === 'skill') {
    // Skill chunks are one per category, so the sourceId is a category slug.
    if (skillCategories.size === 0) return { ok: true, unverifiable: true };
    return skillCategories.has(sourceId)
      ? { ok: true }
      : { ok: false, why: `no skill has category "${sourceId}"` };
  }

  const arrayName = SECTION_SOURCES[section];
  const items = resume?.[arrayName];
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: true, unverifiable: true };
  }
  return items.some((i) => i?.id === sourceId)
    ? { ok: true }
    : { ok: false, why: `no item with id "${sourceId}" in resume ${arrayName}[]` };
};

let unverifiable = 0;
if (resume) {
  for (const q of questions) {
    const refs = [...(q?.expect?.sources ?? []), ...(q?.forbidSources ?? [])];
    for (const ref of refs) {
      const r = resolveSource(ref);
      if (r.unverifiable) {
        unverifiable += 1;
        continue;
      }
      if (!r.ok) fail(`${q.id}: expects "${ref}" but ${r.why}`);
    }
  }
  if (unverifiable > 0) {
    warn(
      `${unverifiable} source reference(s) could not be verified because the matching resume section is still empty — fill data/resume.json`,
    );
  }
} else {
  warn('data/resume.json not found; skipped referential integrity');
}

// ---------------------------------------------------------------------------
// 5. A question cannot both expect and forbid the same source
// ---------------------------------------------------------------------------
for (const q of questions) {
  const expected = new Set(q?.expect?.sources ?? []);
  for (const f of q?.forbidSources ?? []) {
    if (expected.has(f)) fail(`${q.id}: "${f}" is both expected and forbidden`);
  }
}

// ---------------------------------------------------------------------------
// 6. Near-duplicate questions
//
// Two phrasings of one question is a deliberate and useful technique on the
// FAQ side, where both are ingested. Here it is a bug: it double-weights one
// behaviour in the metric while looking like broader coverage.
// ---------------------------------------------------------------------------
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const byText = new Map();
for (const q of questions) {
  if (!q?.question) continue;
  const key = norm(q.question);
  if (byText.has(key)) {
    fail(`${q.id} duplicates the question text of ${byText.get(key)}`);
  }
  byText.set(key, q.id);
}

// ---------------------------------------------------------------------------
// 7. Coverage — the check that stops a set from being all softballs
// ---------------------------------------------------------------------------
const byCategory = new Map();
for (const q of questions) {
  if (!q?.category) continue;
  byCategory.set(q.category, (byCategory.get(q.category) ?? 0) + 1);
}

for (const c of REQUIRED_CATEGORIES) {
  if (!byCategory.has(c)) {
    fail(`no "${c}" questions — the set would gate CI green while testing none of the safety behaviour`);
  }
}

const refusals = questions.filter((q) => q?.behaviour === 'refuse').length;
const answers = questions.length - refusals;

if (answers === 0) {
  fail('every question is a refusal — the set measures no retrieval at all');
}
if (questions.length < TARGET_SET_SIZE) {
  warn(
    `${questions.length} questions; target is ${TARGET_SET_SIZE}–50. One failure currently moves recall by ${(100 / Math.max(answers, 1)).toFixed(1)} points, against a gate tolerance of ${((set.gate?.maxDropFromBaseline ?? 0) * 100).toFixed(0)}.`,
  );
}

// ---------------------------------------------------------------------------
// 8. Gate sanity
// ---------------------------------------------------------------------------
const gate = set.gate ?? {};
if (gate.maxDropFromBaseline > 0.1) {
  warn(`gate.maxDropFromBaseline is ${gate.maxDropFromBaseline} — a tolerance that wide will not catch a real regression`);
}
if (gate.absoluteFloor === 0) {
  warn('gate.absoluteFloor is 0 — repeated "acceptable" drops can then ratchet quality to nothing, each one passing');
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const rel = path.relative(process.cwd(), target);
for (const w of warnings) console.warn(`  warn  ${w}`);
for (const e of errors) console.error(`  error ${e}`);

const counts = [...byCategory.entries()]
  .sort((a, b) => b[1] - a[1])
  .map(([c, n]) => `${c}:${n}`)
  .join('  ');

if (errors.length > 0) {
  console.error(`\n✗ ${rel}: ${errors.length} error(s), ${warnings.length} warning(s)`);
  process.exit(1);
}
console.log(`\n✓ ${rel}: valid — v${set.questionSetVersion}, ${questions.length} questions (${answers} answer, ${refusals} refuse)`);
console.log(`  ${counts}`);
console.log(`  gate: ${gate.ratchetMetric} may drop ${gate.maxDropFromBaseline} from baseline, floor ${gate.absoluteFloor}, refusals must be 100%`);
