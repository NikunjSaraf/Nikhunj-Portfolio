import { BadRequestException, Injectable, type PipeTransform } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../config/config.schema';
import { createChatRequestSchema, type ChatRequestBody } from './chat.schema';

/**
 * Validates the chat request body.
 *
 * It is a class with a constructor rather than a bare function because it
 * needs ConfigService — the maximum length is configuration. The schema is
 * built ONCE here, not per request: zod compiles its validators on
 * construction, and rebuilding one on every request would pay that cost on
 * the hot path for no benefit.
 */
@Injectable()
export class ChatRequestPipe implements PipeTransform<unknown, ChatRequestBody> {
  private readonly schema: ReturnType<typeof createChatRequestSchema>;

  constructor(config: ConfigService<Env, true>) {
    this.schema = createChatRequestSchema(config.get('MAX_QUESTION_LENGTH', { infer: true }));
  }

  transform(value: unknown): ChatRequestBody {
    const result = this.schema.safeParse(value);

    if (!result.success) {
      /**
       * Safe to show. These are field names of a public API and the client's
       * own input — telling someone their message was too long is the whole
       * point. The rule in §8 of the design is about never leaking INTERNAL
       * detail: stack traces, upstream errors, connection strings.
       */
      /**
       * `too_long` rather than `bad_request` when the ONLY problem is length.
       *
       * The contract defines a distinct code for it, and the browser can act
       * on that specifically — nudging the character counter rather than
       * showing a generic failure. Collapsing both into `bad_request` would
       * throw away information the contract already provides for free.
       */
      const tooLong = result.error.issues.every((issue) => issue.code === 'too_big');

      throw new BadRequestException({
        message: z.prettifyError(result.error),
        code: tooLong ? 'too_long' : 'bad_request',
      });
    }

    return result.data;
  }
}
