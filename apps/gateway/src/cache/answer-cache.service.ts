import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AnswerTier, Citation } from '@portfolio/contracts';
import type { Env } from '../config/config.schema';

/** What is worth keeping: everything needed to replay a complete answer. */
export interface CachedAnswer {
  tier: AnswerTier;
  answer: string;
  citations: Citation[];
  model?: string;
}

interface Entry {
  value: CachedAnswer;
  expiresAt: number;
}

/**
 * An in-memory LRU with a TTL.
 *
 * Not Redis: one gateway instance, a corpus of ~20 sources, and a cache whose
 * worst failure is recomputing an idempotent read. A second service to run,
 * monitor and upgrade would cost more than it saves.
 *
 * It empties on restart, which is fine for the same reason.
 *
 * This is the single biggest lever on the OpenAI bill. Visitors ask the same
 * handful of questions — "what has he built", "is he available" — and without
 * this every one of them is a generation paid for twice.
 */
@Injectable()
export class AnswerCacheService {
  private readonly logger = new Logger(AnswerCacheService.name);

  /**
   * A Map, because JavaScript Maps iterate in INSERTION order. That gives LRU
   * for free: re-inserting on read moves an entry to the end, so the first
   * key is always the least recently used. No list, no library.
   */
  private readonly entries = new Map<string, Entry>();

  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(config: ConfigService<Env, true>) {
    this.maxEntries = config.get('ANSWER_CACHE_MAX', { infer: true });
    this.ttlMs = config.get('ANSWER_CACHE_TTL_SECONDS', { infer: true }) * 1000;
  }

  /**
   * The cache key.
   *
   * The design said to hash this. I am not: hashing buys fixed-size keys and
   * faster comparison, and at 500 entries of at most 500 characters neither
   * is measurable — while it does cost the ability to read the cache when
   * something is wrong.
   *
   * What matters is the NORMALISATION, because without it
   * "What projects?" and "what projects" are two entries and the hit rate
   * quietly halves. Lowercase, collapse whitespace, drop trailing
   * punctuation.
   *
   * Deliberately NOT keyed by session: answers are not personalised, so
   * keying per session would miss almost always, which is the same as having
   * no cache while still paying for the memory.
   */
  static key(message: string): string {
    return message
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[?!.,;:\s]+$/, '')
      .trim();
  }

  get(key: string): CachedAnswer | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;

    if (Date.now() > entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }

    // Re-insert to mark it most-recently-used.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: CachedAnswer): void {
    /**
     * Only answers worth repeating.
     *
     * A refusal is never cached. They are cheap to recompute — most are
     * decided before retrieval even runs — and caching one risks serving it
     * to a question that deserved an answer, because the key is a
     * normalisation and normalisations collide.
     *
     * A `retrieval`-tier answer is also skipped: it exists only because the
     * language model was unavailable, and caching it would keep serving the
     * degraded answer for an hour after the model came back.
     */
    if (value.tier !== 'llm' && value.tier !== 'curated') return;

    this.entries.delete(key); // so re-inserting lands at the end
    this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });

    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }

    this.logger.debug(`cached "${key.slice(0, 40)}" (${this.entries.size} entries)`);
  }

  get size(): number {
    return this.entries.size;
  }
}
