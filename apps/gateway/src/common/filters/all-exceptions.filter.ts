import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ExceptionFilter,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { ErrorEvent } from '@portfolio/contracts';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';

/**
 * The last line of defence between an internal error and a visitor's browser.
 *
 * `ErrorEvent.message` is documented in @portfolio/contracts as safe to
 * render. That is a promise, and this filter is what keeps it: everything
 * leaving here is either a message we wrote deliberately, or a generic
 * replacement for one we did not.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * WHAT THIS DOES NOT COVER
 *
 * The chat relay takes @Res() and writes to the response itself, which takes
 * it out of Nest's response pipeline. Errors INSIDE the relay never reach
 * here — which is exactly why ChatService catches its own and emits an
 * `error` frame instead of throwing.
 *
 * What this does cover for /api/chat is everything that runs BEFORE the
 * handler: the throttler guard and the validation pipe. Those throw while
 * the response is still untouched, so they land here normally.
 * ──────────────────────────────────────────────────────────────────────────
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(private readonly isProduction: boolean) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    /**
     * If the response has already begun there is nothing to replace — the
     * status line and headers are on the wire. Writing again would append
     * JSON to the middle of a half-sent event stream, producing a frame no
     * client can parse. End it and let the relay's own guarantee stand.
     */
    if (res.headersSent) {
      this.logger.error(
        `error after response started on ${req.method} ${req.url}: ${describe(exception)}`,
      );
      if (!res.writableEnded) res.end();
      return;
    }

    const { status, body } = this.toSafeResponse(exception, req);
    res.status(status).json(body);
  }

  private toSafeResponse(
    exception: unknown,
    req: Request,
  ): { status: number; body: ErrorEvent & { requestId?: string } } {
    // --- rate limiting --------------------------------------------------
    if (exception instanceof ThrottlerException) {
      return {
        status: HttpStatus.TOO_MANY_REQUESTS,
        body: {
          message: 'Too many questions just now — give it a moment and try again.',
          code: 'rate_limited',
        },
      };
    }

    if (exception instanceof HttpException) {
      const payload = exception.getResponse();

      /**
       * An error WE authored.
       *
       * ChatRequestPipe throws BadRequestException with exactly this shape,
       * and its message names the offending field. That is safe and useful:
       * it describes the caller's own input, not our internals. Telling
       * someone their message was too long is the entire point of the check.
       *
       * The duck-typing is deliberate — anything carrying both `message` and
       * one of our known codes was constructed on purpose, which is the
       * property we actually care about.
       */
      if (isAuthoredError(payload)) {
        return { status: exception.getStatus(), body: payload };
      }

      /**
       * An HttpException from Nest itself — a 404, a 405, a body-parser 413.
       * The status is meaningful; the default message may mention internals,
       * so it is replaced.
       */
      return {
        status: exception.getStatus(),
        body: {
          message: genericFor(exception.getStatus()),
          code: codeFor(exception.getStatus()),
        },
      };
    }

    // --- anything else: a bug, a failed dependency, a thrown string -----
    const requestId = randomUUID();

    /**
     * The real error is LOGGED, never returned. A stack trace in a browser
     * is an invitation. The id is the thread between what the visitor saw
     * and what the log holds — and it is only echoed back in development,
     * where the person reading it is the person who can act on it.
     */
    this.logger.error(
      `[${requestId}] unhandled on ${req.method} ${req.url}: ${describe(exception)}`,
      exception instanceof Error ? exception.stack : undefined,
    );

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: {
        message: 'Something went wrong on our side. Please try again.',
        code: 'unavailable',
        ...(this.isProduction ? {} : { requestId }),
      },
    };
  }
}

const KNOWN_CODES = new Set(['rate_limited', 'too_long', 'unavailable', 'bad_request']);

function isAuthoredError(payload: unknown): payload is ErrorEvent {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as ErrorEvent).message === 'string' &&
    KNOWN_CODES.has(String((payload as ErrorEvent).code))
  );
}

function codeFor(status: number): ErrorEvent['code'] {
  if (status === HttpStatus.TOO_MANY_REQUESTS) return 'rate_limited';
  if (status === HttpStatus.PAYLOAD_TOO_LARGE) return 'too_long';
  if (status < 500) return 'bad_request';
  return 'unavailable';
}

function genericFor(status: number): string {
  switch (status) {
    case HttpStatus.NOT_FOUND:
      return 'That endpoint does not exist.';
    case HttpStatus.PAYLOAD_TOO_LARGE:
      return 'That request was too large.';
    case HttpStatus.METHOD_NOT_ALLOWED:
      return 'That method is not allowed here.';
    default:
      return status < 500
        ? 'Something was wrong with that request.'
        : 'The assistant is unavailable right now.';
  }
}

function describe(exception: unknown): string {
  if (exception instanceof Error) return `${exception.name}: ${exception.message}`;
  return String(exception);
}
