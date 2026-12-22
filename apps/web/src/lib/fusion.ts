/**
 * Reciprocal rank fusion — the same combination the Python service asks
 * Qdrant to perform server-side, done here over two local result lists.
 *
 * RRF combines RANKS, not scores, which is the whole point: a BM25 score of
 * 7.2 and a cosine of 0.71 are not comparable quantities, and any attempt to
 * weight them against each other needs a calibration that does not exist.
 * Rank one from either list is rank one.
 *
 *     rrf(d) = Σ  1 / (K + rank_i(d))
 *
 * K dampens the top of each list. The value 60 is the one from the original
 * paper and the one Qdrant uses, so the browser and the server agree.
 */

import type { MockChunk } from './chunks';

const K = 60;

export interface Ranked {
  chunk: MockChunk;
  score: number;
}

export interface FusedHit {
  chunk: MockChunk;
  /** The fused rank score. Not a similarity — see below. */
  score: number;
  lexical: number | null;
  dense: number | null;
}

/**
 * Fuse two ranked lists.
 *
 * The returned `score` is an RRF artefact in roughly [0, 0.033], not a
 * similarity, and it must never be shown to a visitor as a confidence. The
 * per-source scores are kept alongside precisely so that thresholds and the
 * citation UI can use a real number instead.
 */
export function fuse(lexical: Ranked[], dense: Ranked[], topK = 4): FusedHit[] {
  const acc = new Map<string, FusedHit>();

  const absorb = (list: Ranked[], key: 'lexical' | 'dense') => {
    list.forEach((hit, i) => {
      const id = hit.chunk.chunkId;
      const cur = acc.get(id) ?? { chunk: hit.chunk, score: 0, lexical: null, dense: null };
      cur.score += 1 / (K + i + 1);
      cur[key] = hit.score;
      acc.set(id, cur);
    });
  };

  absorb(lexical, 'lexical');
  absorb(dense, 'dense');

  return [...acc.values()].sort((a, b) => b.score - a.score).slice(0, topK);
}
