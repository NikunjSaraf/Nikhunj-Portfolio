import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/config.schema';
import type { ChatRequestBody } from './chat.schema';

/**
 * The only thing in the gateway that talks to the AI service.
 *
 * Isolated deliberately: the shared secret, the URL and the timeout are
 * decided in exactly one place, and nothing else can accidentally call
 * upstream without them.
 */
@Injectable()
export class AiClientService {
  private readonly logger = new Logger(AiClientService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  /**
   * Opens the upstream stream. Returns the raw Response — the caller owns the
   * body, because only the caller knows when the client has gone away.
   *
   * `signal` carries BOTH reasons to stop: the browser disconnected, or we
   * waited too long. AbortSignal.any merges them so fetch needs only one.
   */
  async openChatStream(body: ChatRequestBody, signal: AbortSignal): Promise<Response> {
    const base = this.config.get('AI_SERVICE_URL', { infer: true });
    const url = new URL('/chat', base);

    const timeout = AbortSignal.timeout(this.config.get('AI_REQUEST_TIMEOUT_MS', { infer: true }));

    this.logger.debug(`→ ${url.toString()} (session ${body.sessionId})`);

    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        /**
         * The shared secret. The AI service sits on the internal network with
         * no route from the internet, but this is the second layer: anything
         * else that ends up on that network still cannot call it.
         */
        'x-internal-key': this.config.get('INTERNAL_API_KEY', { infer: true }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, timeout]),
    });
  }
}
