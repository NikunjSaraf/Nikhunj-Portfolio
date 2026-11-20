#!/usr/bin/env node
/**
 * Validates data/resume.json beyond what JSON Schema can express.
 *
 *   node scripts/validate-content.mjs [path/to/resume.json]
 *
 * Runs in CI on every pull request. A failure here means the ingester would
 * have produced broken citations, dangling skill links, or a chunk containing
 * contact details.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const DATA_DIR = path.resolve(import.meta.dirname, '..', 'data');
const target = process.argv[2] ?? path.join(DATA_DIR, 'resume.json');
const schemaPath = path.join(DATA_DIR, 'resume.schema.json');

const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

/** Sections whose items carry an `id` and become chunk provenance keys. */
const ID_SECTIONS = [
  'experience',
  'projects',
  'skills',
  'education',
  'publications',
  'awards',
  'certifications',
  'faq',
];

// ---------------------------------------------------------------------------
// 1. JSON Schema
// ---------------------------------------------------------------------------
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
const resume = JSON.parse(fs.readFileSync(target, 'utf8'));

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);

if (!validate(resume)) {
  for (const e of validate.errors ?? []) {
    fail(`schema ${e.instancePath || '/'} ${e.message} ${JSON.stringify(e.params)}`);
  }
}

// ---------------------------------------------------------------------------
// 2. Identifier uniqueness
//
// Chunk ids are derived as `<section>.<itemId>#<ordinal>`, and the UI uses the
// item id as a scroll anchor. Globally unique ids keep both unambiguous.
// ---------------------------------------------------------------------------
const seen = new Map(); // id -> section
for (const section of ID_SECTIONS) {
  for (const item of resume[section] ?? []) {
    if (!item?.id) continue;
    if (seen.has(item.id)) {
      fail(`duplicate id "${item.id}" in ${section} (already used in ${seen.get(item.id)})`);
    }
    seen.set(item.id, section);
  }
}

// ---------------------------------------------------------------------------
// 3. Referential integrity: every referenced skill id must exist
// ---------------------------------------------------------------------------
const skillIds = new Set((resume.skills ?? []).map((s) => s.id));
for (const section of ['experience', 'projects']) {
  for (const item of resume[section] ?? []) {
    for (const ref of item.skills ?? []) {
      if (!skillIds.has(ref)) {
        fail(`${section}/${item.id} references unknown skill "${ref}"`);
      }
    }
  }
}

// Unreferenced skills are legal but usually a sign of a forgotten link.
const referenced = new Set(
  ['experience', 'projects'].flatMap((s) => (resume[s] ?? []).flatMap((i) => i.skills ?? [])),
);
for (const id of skillIds) {
  if (!referenced.has(id)) {
    warn(`skill "${id}" is not referenced by any experience or project`);
  }
}

// ---------------------------------------------------------------------------
// 4. Date sanity
// ---------------------------------------------------------------------------
const now = new Date();
const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

const checkRange = (label, start, end) => {
  if (start && start > thisMonth) fail(`${label} startDate ${start} is in the future`);
  if (end && start && end < start) fail(`${label} endDate ${end} precedes startDate ${start}`);
  if (end && end > thisMonth) fail(`${label} endDate ${end} is in the future (use null for current)`);
};

for (const section of ['experience', 'projects', 'education']) {
  for (const item of resume[section] ?? []) {
    checkRange(`${section}/${item.id}`, item.startDate, item.endDate);
  }
}
for (const p of resume.publications ?? []) {
  if (p.date > thisMonth) fail(`publications/${p.id} date ${p.date} is in the future`);
}
for (const c of resume.certifications ?? []) {
  if (c.expiresAt && c.expiresAt < thisMonth) {
    warn(`certification "${c.id}" expired in ${c.expiresAt} and is still listed`);
  }
}

// Exactly one current role is the common case; more than one is worth a look.
const current = (resume.experience ?? []).filter((e) => e.endDate === null);
if (current.length > 1) {
  warn(`${current.length} experience entries have endDate null (concurrent roles?)`);
}

// ---------------------------------------------------------------------------
// 5. Contact-detail guard
//
// The ingester's allowlist skips `profile.contact`, so nothing there can ever
// be embedded. That protection does NOT extend to an email or phone number
// pasted into a story, summary or highlight — those ARE ingested, and the
// model would happily recite them. This is the check that catches that.
// ---------------------------------------------------------------------------
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.]{2,}/g;
const PHONE_RE = /(?:\+\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?){2,4}\d{2,4}/g;

/** Walk every string that the ingester will read, skipping excluded paths. */
const EXCLUDED_PATHS = ['profile.contact'];
const walk = (node, p, out) => {
  if (EXCLUDED_PATHS.some((ex) => p === ex || p.startsWith(`${ex}.`))) return;
  if (typeof node === 'string') out.push([p, node]);
  else if (Array.isArray(node)) node.forEach((v, i) => walk(v, `${p}[${i}]`, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) walk(v, p ? `${p}.${k}` : k, out);
  }
};

const ingestedStrings = [];
walk(resume, '', ingestedStrings);

for (const [p, value] of ingestedStrings) {
  // URLs legitimately contain digit runs; don't phone-match them.
  if (/^https?:\/\//.test(value)) continue;
  for (const hit of value.match(EMAIL_RE) ?? []) {
    fail(`${p} contains an email address ("${hit}") that WOULD be ingested — move it to profile.contact`);
  }
  if (p.endsWith('.url') || p.endsWith('.doi') || p.endsWith('.credentialId')) continue;
  for (const hit of value.match(PHONE_RE) ?? []) {
    if (hit.replace(/\D/g, '').length >= 8) {
      fail(`${p} may contain a phone number ("${hit.trim()}") that WOULD be ingested — move it to profile.contact`);
    }
  }
}

// ---------------------------------------------------------------------------
// 6. FAQ hygiene
// ---------------------------------------------------------------------------
for (const f of resume.faq ?? []) {
  const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const qs = new Set([norm(f.question)]);
  for (const v of f.variants ?? []) {
    if (qs.has(norm(v))) warn(`faq/${f.id} variant duplicates the question`);
    qs.add(norm(v));
  }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const rel = path.relative(process.cwd(), target);
for (const w of warnings) console.warn(`  warn  ${w}`);
for (const e of errors) console.error(`  error ${e}`);

if (errors.length > 0) {
  console.error(`\n✗ ${rel}: ${errors.length} error(s), ${warnings.length} warning(s)`);
  process.exit(1);
}
console.log(`\n✓ ${rel}: valid (${warnings.length} warning(s))`);
