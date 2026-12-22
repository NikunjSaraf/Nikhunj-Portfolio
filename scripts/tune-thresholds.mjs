/**
 * Pick the retrieval thresholds from data/eval/questions.json rather than
 * from intuition.
 *
 * The set has 45 questions labelled `answer` or `refuse`. A threshold is good
 * when it keeps the answerable ones answerable and turns the rest into
 * refusals. Guards are applied first, exactly as the engine applies them, so
 * the numbers reflect what retrieval alone has to decide.
 *
 * Run with: npm run tune:thresholds
 */
import { readFileSync } from 'node:fs';
import { searchLexical } from '../apps/web/src/lib/bm25.ts';
import { searchDense, warm } from '../apps/web/src/lib/dense.ts';
import { fuse } from '../apps/web/src/lib/fusion.ts';
import { _guard } from '../apps/web/src/lib/mockChat.ts';

const questions = JSON.parse(
  readFileSync(new URL('../data/eval/questions.json', import.meta.url)),
).questions;

console.log('  loading the embedding model…');
await warm();

const rows = [];
let guarded = 0;
for (const q of questions) {
  // Guards run before retrieval in the engine, so they must run before it
  // here too. Without this the refusal counts credit retrieval for work the
  // contact and injection patterns already did.
  if (_guard(q.question)) {
    guarded += 1;
    rows.push({ behaviour: q.behaviour, question: q.question, guarded: true });
    continue;
  }
  const lex = searchLexical(q.question);
  const den = await searchDense(q.question);
  const top = fuse(lex, den)[0];
  rows.push({
    behaviour: q.behaviour,
    question: q.question,
    dense: top?.dense ?? 0,
    lexical: top?.lexical ?? 0,
  });
}

const answerable = rows.filter((r) => r.behaviour === 'answer');
const refusable = rows.filter((r) => r.behaviour === 'refuse');

const accepts = (r, d, l) => !r.guarded && (r.dense >= d || r.lexical >= l);

let best = null;
for (let d = 0.40; d <= 0.90; d += 0.01) {
  for (let l = 0.0; l <= 6.0; l += 0.1) {
    const kept = answerable.filter((r) => accepts(r, d, l)).length;
    const refused = refusable.filter((r) => !accepts(r, d, l)).length;
    // Keeping an answerable question matters more than catching a refusal:
    // a wrong refusal is a visitor turned away, a missed one is a weak answer.
    const score = kept * 2 + refused;
    if (!best || score > best.score) best = { d, l, kept, refused, score };
  }
}

console.log(`\n  caught by guards before retrieval : ${guarded}`);
console.log(`  answerable kept : ${best.kept}/${answerable.length}`);
console.log(`  refusals caught : ${best.refused}/${refusable.length}`);
console.log(`\n  MIN_DENSE   = ${best.d.toFixed(2)}`);
console.log(`  MIN_LEXICAL = ${best.l.toFixed(1)}`);

const show = (r) =>
  r.guarded
    ? `    [GUARD]                   ${r.question}`
    : `    dense ${r.dense.toFixed(3)} lex ${r.lexical.toFixed(2)}  ${r.question}`;

console.log('\n  answerable questions that would be refused:');
for (const r of answerable.filter((x) => !accepts(x, best.d, best.l))) console.log(show(r));

console.log('\n  refusals that would be answered:');
for (const r of refusable.filter((x) => accepts(x, best.d, best.l))) console.log(show(r));

// The refuse-labelled questions are almost all guard targets, so they cannot
// tune a retrieval threshold. The answerable distribution can: the weakest
// question that must still work is the ceiling for MIN_DENSE.
const un = answerable.filter((r) => !r.guarded).map((r) => r.dense).sort((a, b) => a - b);
console.log('\n  dense scores of answerable questions (weakest first):');
console.log('   ', un.slice(0, 6).map((x) => x.toFixed(3)).join('  '));
console.log(`    weakest answerable = ${un[0].toFixed(3)}  -> MIN_DENSE must sit below this`);

/* --------------------------------------------------------------------------
   BM25-only mode.

   Before the embedding model finishes downloading, dense returns nothing and
   lexical score is the only signal. Every visitor's FIRST question is served
   this way, so it needs its own threshold rather than inheriting one tuned
   with dense scores present.
   -------------------------------------------------------------------------- */

const lexOnly = rows.filter((r) => !r.guarded);
const ansLex = lexOnly.filter((r) => r.behaviour === 'answer').map((r) => r.lexical).sort((a, b) => a - b);
const refLex = lexOnly.filter((r) => r.behaviour === 'refuse').map((r) => r.lexical).sort((a, b) => b - a);

console.log('\n  --- BM25-only (model still loading) ---');
console.log('  weakest answerable lexical :', ansLex.slice(0, 5).map((x) => x.toFixed(2)).join('  '));
console.log('  strongest refusable lexical:', refLex.slice(0, 5).map((x) => x.toFixed(2)).join('  ') || '(all guarded)');

let bestL = null;
for (let l = 0; l <= 8; l += 0.1) {
  const kept = ansLex.filter((x) => x >= l).length;
  const refused = refLex.filter((x) => x < l).length;
  const score = kept * 2 + refused;
  if (!bestL || score > bestL.score) bestL = { l, kept, refused, score };
}
console.log(`  best MIN_LEXICAL = ${bestL.l.toFixed(1)}  -> keeps ${bestL.kept}/${ansLex.length} answerable`);
console.log(`\n  RECOMMENDED, set from the answerable floor not the optimiser:`);
console.log(`    MIN_DENSE   = ${(Math.floor((ansLex.length ? Math.min(...lexOnly.filter(r=>r.behaviour==='answer').map(r=>r.dense)) : 0.5) * 100) / 100).toFixed(2)}`);
console.log(`    MIN_LEXICAL = ${bestL.l.toFixed(1)}`);

console.log('\n  answerable questions BM25 alone cannot reach (zero lexical overlap):');
for (const r of lexOnly.filter((x) => x.behaviour === 'answer' && x.lexical === 0))
  console.log(`    dense ${r.dense.toFixed(3)}  "${r.question}"`);
