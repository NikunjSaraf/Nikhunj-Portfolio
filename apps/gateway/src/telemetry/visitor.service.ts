import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongoClient, type Collection, type Db } from 'mongodb';
import type { Env } from '../config/config.schema';
import type { VisitEvent } from './visitor.schema';

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The gateway's ONLY database write (ADR-0007).
 *
 * It owns `visitors` because it is the only service that sees a request's
 * origin — deriving a country and classifying a user agent are edge concerns,
 * not AI ones. It reads nothing on the request path and touches no other
 * collection. If a second reason to open Mongo ever appears here, the
 * boundary has moved and ADR-0002 needs rewriting rather than qualifying.
 *
 * The privacy rules are TIGHTER here than elsewhere precisely because this
 * collection exists to tell Nikhunj something rather than to serve an answer.
 */
@Injectable()
export class VisitorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VisitorService.name);
  private client?: MongoClient;
  private visitors?: Collection;

  constructor(private readonly config: ConfigService<Env, true>) {}

  async onModuleInit(): Promise<void> {
    try {
      this.client = new MongoClient(this.config.get('MONGODB_URI', { infer: true }), {
        // Short, because telemetry must never be the reason a visit is slow.
        serverSelectionTimeoutMS: 3000,
      });
      await this.client.connect();
      const db: Db = this.client.db();
      this.visitors = db.collection('visitors');
      this.logger.log('visitors collection ready');
    } catch (error) {
      /**
       * A telemetry failure must NOT stop the gateway booting. The site works
       * perfectly without analytics; it does not work at all without the
       * chat. Degrading here is the correct trade.
       */
      this.logger.warn(
        `visitor telemetry disabled — could not reach Mongo: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.close();
  }

  /**
   * Upsert one visit.
   *
   * The caller has ALREADY responded 204. Nothing here can slow a visit down
   * or fail one, which is why every error is swallowed into a log line.
   */
  async record(event: VisitEvent, country: string | null, userAgent: string): Promise<void> {
    if (!this.visitors) return;

    const now = new Date();
    const { sessionId, questionsAsked, lensChangedTo, cardsOpened, railsReached, ...rest } = event;

    try {
      await this.visitors.updateOne(
        { sessionId },
        {
          $set: {
            ...rest,
            lastSeenAt: now,
            // Derived at the edge. The IP itself is never written, never
            // logged, and does not survive this function.
            ...(country ? { country } : {}),
            ...classifyUserAgent(userAgent),
          },
          $setOnInsert: {
            sessionId,
            startedAt: now,
            // The TTL index does the deleting. Relying on a cleanup job to
            // remember would mean retention depends on someone's diligence.
            expiresAt: new Date(now.getTime() + NINETY_DAYS_MS),
          },
          // Arrays are UNIONED, not replaced: the browser sends what it knows
          // so far, several times a visit, and replacing would make the last
          // beacon the only one that counted.
          ...(questionsAsked?.length ||
          lensChangedTo?.length ||
          cardsOpened?.length ||
          railsReached?.length
            ? {
                $addToSet: {
                  ...(questionsAsked?.length
                    ? { questionsAsked: { $each: questionsAsked.map((q) => ({ ...q, at: now })) } }
                    : {}),
                  ...(lensChangedTo?.length ? { lensChangedTo: { $each: lensChangedTo } } : {}),
                  ...(cardsOpened?.length ? { cardsOpened: { $each: cardsOpened } } : {}),
                  ...(railsReached?.length ? { railsReached: { $each: railsReached } } : {}),
                },
              }
            : {}),
        },
        { upsert: true },
      );
    } catch (error) {
      this.logger.warn(
        `visit write failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/**
 * A user agent reduced to two low-entropy facts.
 *
 * The full string is high-entropy enough to help re-identify someone across
 * sessions, which is exactly what this collection must not enable. Family and
 * device class answer every question worth asking ("do people read this on a
 * phone?") and nothing else.
 */
export function classifyUserAgent(ua: string): {
  browserFamily: string | null;
  deviceClass: 'desktop' | 'tablet' | 'mobile' | null;
} {
  if (!ua) return { browserFamily: null, deviceClass: null };

  const family =
    // Order matters: Edge and Chrome both claim "Chrome"; Chrome claims
    // "Safari". Most specific first.
    /Edg\//.test(ua)
      ? 'Edge'
      : /OPR\/|Opera/.test(ua)
        ? 'Opera'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : null;

  const deviceClass = /iPad|Tablet/i.test(ua)
    ? ('tablet' as const)
    : /Mobi|Android|iPhone/i.test(ua)
      ? ('mobile' as const)
      : ('desktop' as const);

  return { browserFamily: family, deviceClass };
}
