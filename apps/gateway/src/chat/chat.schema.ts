import { CHAT_LIMITS } from '@portfolio/contracts';
import { z } from 'zod';

/**
 * The request body for POST /api/chat.
 *
 * Built from a factory rather than declared as a constant because the maximum
 * length is configuration, not a literal: MAX_QUESTION_LENGTH comes from the
 * environment and the config schema already asserts it equals
 * CHAT_LIMITS.maxMessageChars, so the browser's character counter and the
 * server's limit cannot drift apart.
 *
 * z.strictObject rather than z.object: unknown keys are REJECTED, not quietly
 * dropped. A client sending `{ message, sessionId, temperature: 2 }` is
 * telling you it believes this API takes a temperature. Silently ignoring it
 * means that belief survives — and whoever wrote it debugs the wrong thing.
 * The equivalent in class-validator is forbidNonWhitelisted, and the argument
 * for it is the same.
 */
export function createChatRequestSchema(maxMessageChars: number) {
  return z.strictObject({
    message: z
      .string()
      .trim()
      .min(
        CHAT_LIMITS.minMessageChars,
        `must be at least ${CHAT_LIMITS.minMessageChars} characters`,
      )
      .max(maxMessageChars, `must be at most ${maxMessageChars} characters`),

    /**
     * The browser generates this with crypto.randomUUID(). Validating the
     * format keeps the `visitors` collection's primary key well-formed and
     * stops a client inventing its own scheme — the collection upserts on
     * this value, so a malformed one would create junk rows rather than fail.
     *
     * It is NOT a user id and nothing is authenticated by it.
     */
    sessionId: z.uuid('must be a UUID, as produced by crypto.randomUUID()'),
  });
}

export type ChatRequestBody = z.infer<ReturnType<typeof createChatRequestSchema>>;
