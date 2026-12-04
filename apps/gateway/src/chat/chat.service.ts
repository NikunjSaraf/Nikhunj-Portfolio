import { Injectable, Logger } from '@nestjs/common';
import { ChatEvent, type DoneEvent } from '@portfolio/contracts';
import type { Response } from 'express';
import { AnswerCacheService, type CachedAnswer } from '../cache/answer-cache.service';
import { AiClientService } from './ai-client.service';
import type { ChatRequestBody } from './chat.schema';
import { readSseFrames, sseFrame, SSE_HEARTBEAT } from './sse';

/** Long enough not to be chatty, short enough to beat an idle proxy timeout. */
const HEARTBEAT_MS = 15_000;

/**
 * Pacing for a cached answer. See `replay` below for why a cache hit is
 * deliberately NOT instant.
 */
const REPLAY_TOKEN_MS = 10;

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly ai: AiClientService,
    private readonly cache: AnswerCacheService,
  ) {}

  /**
   * Relays one answer from the AI service to the browser.
   *
   * The contract this method owes the caller: **the stream always ends with
   * exactly one terminal event**, `done` or `error`. A browser left with a
   * half answer and no terminal frame shows a spinner forever, which is worse
   * than an error — the visitor cannot tell whether to wait or give up.
   */
  async relay(body: ChatRequestBody, res: Response): Promise<void> {
    // -------------------------------------------------------------------
    // Headers, then flush them immediately.
    //
    // Without flushHeaders() Node may hold the head until the first body
    // write, so the browser does not know it is receiving a stream until
    // content arrives — which defeats showing a "searching" state.
    //
    // no-transform and X-Accel-Buffering tell intermediaries not to buffer.
    // Caddy is already configured with flush_interval -1, but these cost
    // nothing and protect against a proxy being added in front later.
    // -------------------------------------------------------------------
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    // -------------------------------------------------------------------
    // Stop upstream when the browser goes away.
    //
    // On `res`, not `req`: the request stream has already ended by the time
    // this runs (the body was parsed), so a 'close' listener on req would be
    // registered after the event it waits for.
    //
    // Without this, every abandoned chat leaks an upstream connection AND an
    // in-flight generation — which in production is money spent producing an
    // answer nobody will read.
    // -------------------------------------------------------------------
    const abort = new AbortController();
    let clientGone = false;

    res.on('close', () => {
      if (res.writableFinished) return; // finished normally, not an abort
      clientGone = true;
      abort.abort(new Error('client disconnected'));
      this.logger.debug(`client disconnected (session ${body.sessionId})`);
    });

    // -------------------------------------------------------------------
    // Heartbeat.
    //
    // Retrieval before the first token can take seconds, and an idle
    // connection gets reaped by intermediaries. A comment frame keeps it
    // alive and is ignored by the client.
    //
    // Cleared in the finally below. A leaked interval writing to a closed
    // response throws on every tick, forever.
    // -------------------------------------------------------------------
    const heartbeat = setInterval(() => {
      if (!clientGone && !res.writableEnded) res.write(SSE_HEARTBEAT);
    }, HEARTBEAT_MS);

    /** Has a terminal frame been sent? Drives the guarantee in `finally`. */
    let terminated = false;

    const send = (event: string, data: unknown): void => {
      if (clientGone || res.writableEnded) return;
      res.write(sseFrame(event, data));
      if (event === ChatEvent.Done || event === ChatEvent.Error) terminated = true;
    };

    const cacheKey = AnswerCacheService.key(body.message);

    try {
      const hit = this.cache.get(cacheKey);
      if (hit) {
        this.logger.debug(`cache hit for "${cacheKey.slice(0, 40)}"`);
        await this.replay(hit, send, () => clientGone);
        terminated = true;
        return;
      }

      const upstream = await this.ai.openChatStream(body, abort.signal);

      if (!upstream.ok || !upstream.body) {
        /**
         * The upstream status is deliberately NOT forwarded. Its body may
         * carry a stack trace or an internal detail, and `ErrorEvent.message`
         * is documented in the contract as safe to render — so it has to be
         * made safe here.
         */
        this.logger.error(`AI service returned ${upstream.status}`);
        send(ChatEvent.Error, {
          message: 'The assistant is unavailable right now.',
          code: 'unavailable',
        });
        return;
      }

      for await (const frame of readSseFrames(upstream.body)) {
        if (clientGone) break;
        send(frame.event, frame.data);

        /**
         * The `done` frame already carries everything a replay needs — tier,
         * the complete answer, citations and model — so there is no reason to
         * accumulate tokens as they pass. Reading the terminal frame is both
         * simpler and safer: a stream that never completes never populates
         * the cache, which is exactly right.
         */
        if (frame.event === ChatEvent.Done) {
          const done = frame.data as DoneEvent;
          this.cache.set(cacheKey, {
            tier: done.tier,
            answer: done.answer,
            citations: done.citations ?? [],
            ...(done.model ? { model: done.model } : {}),
          });
        }
      }
    } catch (error) {
      // An abort because the client left is not a failure — there is nobody
      // to tell, and the finally below must not invent an error frame for a
      // response that is already gone.
      if (clientGone) return;

      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      this.logger.error(
        `relay failed (session ${body.sessionId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );

      send(ChatEvent.Error, {
        message: timedOut
          ? 'That took too long — please try again.'
          : 'The assistant is unavailable right now.',
        code: 'unavailable',
      });
    } finally {
      clearInterval(heartbeat);

      /**
       * THE GUARANTEE.
       *
       * If the upstream died mid-stream it sent no terminal frame, and
       * without this the browser keeps its spinner forever. Reaching here
       * unterminated means something ended the stream that was not us.
       */
      if (!terminated && !clientGone && !res.writableEnded) {
        this.logger.warn(`upstream ended without a terminal event (session ${body.sessionId})`);
        res.write(
          sseFrame(ChatEvent.Error, {
            message: 'The answer was cut short. Please try again.',
            code: 'unavailable',
          }),
        );
      }

      if (!res.writableEnded) res.end();
    }
  }

  /**
   * Streams a cached answer back as if it were being generated.
   *
   * The obvious implementation returns it instantly in one `done` frame. That
   * is faster, and it is wrong.
   *
   * The UI renders a streaming answer with a caret and a "searching" state.
   * An answer that appears complete and instant does not look like a faster
   * version of the same thing — it looks like a DIFFERENT KIND of answer, and
   * a visitor reasonably wonders whether they got the canned one. Nobody
   * should be able to tell whether they were the first person to ask.
   *
   * So the latency we saved upstream is spent again here, on purpose, buying
   * a consistent experience with it. ~10ms per word against ~18ms live: still
   * noticeably quicker, still recognisably the same thing.
   *
   * latencyMs reports the REAL elapsed replay time rather than the original
   * generation's. Reporting a number that was not measured would be a small
   * lie in a project whose whole argument is that it does not fabricate.
   */
  private async replay(
    hit: CachedAnswer,
    send: (event: string, data: unknown) => void,
    clientGone: () => boolean,
  ): Promise<void> {
    const started = Date.now();

    send(ChatEvent.Sources, { tier: hit.tier, citations: hit.citations });

    for (const word of hit.answer.match(/\S+\s*/g) ?? []) {
      if (clientGone()) return;
      send(ChatEvent.Token, { text: word });
      await new Promise((resolve) => setTimeout(resolve, REPLAY_TOKEN_MS));
    }

    if (clientGone()) return;

    send(ChatEvent.Done, {
      tier: hit.tier,
      answer: hit.answer,
      citations: hit.citations,
      latencyMs: Date.now() - started,
      ...(hit.model ? { model: hit.model } : {}),
    });
  }
}
