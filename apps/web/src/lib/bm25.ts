/**
 * BM25 over the resume chunks.
 *
 * This is the layer that always works. It needs no model, no download and no
 * network: the index is built from the 65 chunks at module load, which costs
 * under a millisecond, so the first question a visitor asks is answered
 * immediately while the embedding model is still loading in the background.
 *
 * WHY NOT THE OLD SCORER
 * What this replaces counted substring hits and divided by the number of
 * query terms. That has no notion of how common a word is, so a match on
 * "name" (which appears in one chunk, about named vectors) counted exactly as
 * much as a match on "Flutter". BM25 weights by inverse document frequency,
 * so a rare word carries the match and a common one barely moves it.
 *
 * It also saturates: the tenth occurrence of a term in one chunk adds almost
 * nothing, which stops a long passage from winning on repetition alone.
 */

import { mockChunks, type MockChunk } from './chunks';

/** Standard BM25 parameters. k1 controls saturation, b length normalisation. */
const K1 = 1.4;
const B = 0.72;

/** A title hit is worth this many body hits — the title is the chunk's claim. */
const TITLE_BOOST = 2.5;

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'if',
  'then',
  'of',
  'to',
  'in',
  'on',
  'at',
  'for',
  'with',
  'by',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'do',
  'does',
  'did',
  'doing',
  'have',
  'has',
  'had',
  'having',
  'he',
  'she',
  'it',
  'they',
  'his',
  'her',
  'its',
  'their',
  'you',
  'your',
  'i',
  'me',
  'my',
  'we',
  'our',
  'what',
  'which',
  'who',
  'whom',
  'this',
  'that',
  'these',
  'those',
  'there',
  'here',
  'us',
  'so',
  'about',
  'can',
  'could',
  'would',
  'should',
  'will',
  'tell',
  'give',
  'show',
  'any',
]);

/**
 * Deliberately crude suffix stripping, not a real stemmer.
 *
 * A full Porter implementation is a few hundred lines to resolve cases this
 * corpus does not contain. What matters here is that "engineering",
 * "engineers" and "engineer" collide, and that "databases" finds "database".
 * Order matters: the longest suffix must be tried first.
 */
function stem(t: string): string {
  if (t.length <= 3) return t;
  for (const suf of [
    'ational',
    'iveness',
    'fulness',
    'ousness',
    'ization',
    'ations',
    'ingly',
    'edly',
    'ments',
    'ences',
    'ances',
    'ities',
    'ement',
    'ing',
    'ies',
    'ment',
    'ence',
    'ance',
    'ity',
    'ers',
    'ed',
    'es',
    'ly',
    's',
  ]) {
    if (t.length > suf.length + 2 && t.endsWith(suf)) {
      const base = t.slice(0, -suf.length);
      return suf === 'ies' ? `${base}y` : base;
    }
  }
  return t;
}

export function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

interface Doc {
  chunk: MockChunk;
  /** term -> weighted frequency (title hits already boosted). */
  tf: Map<string, number>;
  len: number;
}

function buildIndex() {
  const docs: Doc[] = mockChunks.map((chunk) => {
    const tf = new Map<string, number>();
    const add = (terms: string[], weight: number) => {
      for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + weight);
    };
    // The body is everything after the header line, which the title repeats.
    const body = chunk.text.split('\n').slice(1).join(' ');
    add(tokenize(body), 1);
    add(tokenize(chunk.title), TITLE_BOOST);
    if (chunk.subtitle) add(tokenize(chunk.subtitle), TITLE_BOOST / 2);

    let len = 0;
    for (const v of tf.values()) len += v;
    return { chunk, tf, len };
  });

  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);

  const avgLen = docs.reduce((a, d) => a + d.len, 0) / docs.length;
  const N = docs.length;

  // Probabilistic IDF with the usual +0.5 smoothing, floored at a small
  // positive value: a term in every chunk should contribute ~nothing, not a
  // negative score that actively penalises matching it.
  const idf = new Map<string, number>();
  for (const [t, n] of df) idf.set(t, Math.max(1e-6, Math.log(1 + (N - n + 0.5) / (n + 0.5))));

  return { docs, idf, avgLen };
}

const INDEX = buildIndex();

export interface LexicalHit {
  chunk: MockChunk;
  score: number;
}

/** BM25 scores, descending, zero-scoring chunks dropped. */
export function searchLexical(query: string): LexicalHit[] {
  const terms = tokenize(query);
  if (terms.length === 0) return [];

  const out: LexicalHit[] = [];
  for (const d of INDEX.docs) {
    let score = 0;
    for (const t of terms) {
      const f = d.tf.get(t);
      if (!f) continue;
      const denom = f + K1 * (1 - B + (B * d.len) / INDEX.avgLen);
      score += (INDEX.idf.get(t) ?? 0) * ((f * (K1 + 1)) / denom);
    }
    if (score > 0) out.push({ chunk: d.chunk, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Exact FAQ question match, before any scoring.
 *
 * "who are you?" and "what do you do" are the two most common opening
 * questions and both tokenize to NOTHING — every word is a stopword — so
 * BM25 scores them zero and cannot answer either. The embedding model gets
 * them right (0.930 and 0.904), but it may still be downloading when the
 * first question arrives.
 *
 * They are also, word for word, the titles of two curated FAQ entries. So
 * match the question directly against those titles first. No model, no
 * scoring, no stopwords — just a normalised string compare.
 */
const FAQ_BY_QUESTION = new Map(
  mockChunks
    .filter((c) => c.isCurated)
    .map((c) => [normaliseQuestion(c.title.replace(/^Q:\s*/, '')), c] as const),
);

function normaliseQuestion(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The curated chunk whose question is literally this question, if any. */
export function exactFaq(query: string): MockChunk | null {
  return FAQ_BY_QUESTION.get(normaliseQuestion(query)) ?? null;
}

/** Exposed for tests and threshold tuning. */
export const _internals = { stem, idf: INDEX.idf, avgLen: INDEX.avgLen };
