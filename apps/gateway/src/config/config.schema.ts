import { CHAT_LIMITS } from '@portfolio/contracts';
import { z } from 'zod';

/**
 * Every environment variable the gateway reads, validated at boot.
 *
 * The point is not tidiness. A gateway that starts with INTERNAL_API_KEY
 * undefined will happily send unauthenticated requests to the AI service, and
 * you find out in production. Validation here turns a silent misconfiguration
 * into a refusal to start.
 *
 * Two things about env vars that shape all of this:
 *
 *   1. They are ALWAYS strings. `GATEWAY_PORT=3000` arrives as "3000", so
 *      every numeric field needs z.coerce.number() — plain z.number() rejects
 *      it. Coercing here means the rest of the app gets real numbers.
 *
 *   2. Absent is not the same as invalid. NODE_ENV is set by Docker but not by
 *      `nest start`, so it gets a default rather than being required. A
 *      variable that is correct to omit must never block a boot.
 */

/** The value sitting in .env.example. Shipping it would publish the secret. */
const PLACEHOLDER_INTERNAL_KEY = 'change-me-openssl-rand-hex-32';

const envSchema = z
  .object({
    // --- runtime -----------------------------------------------------------
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    GATEWAY_PORT: z.coerce.number().int().positive().default(3000),

    // --- edge --------------------------------------------------------------
    // One comma-separated string in, a clean array out, so no consumer has to
    // remember to split it. Empty entries are dropped: a trailing comma is a
    // typo, not an origin of "".
    CORS_ORIGINS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).min(1, 'at least one origin is required')),

    // --- the AI service ------------------------------------------------------
    AI_SERVICE_URL: z.url(),
    INTERNAL_API_KEY: z
      .string()
      .min(32, 'must be at least 32 characters — generate with: openssl rand -hex 32')
      .refine(
        (key) => key !== PLACEHOLDER_INTERNAL_KEY,
        'is still the placeholder from .env.example, which is committed to the repository. Generate a real one: openssl rand -hex 32',
      ),
    AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),

    // --- limits ---------------------------------------------------------------
    RATE_LIMIT_TTL_SECONDS: z.coerce.number().int().positive(),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive(),
    MAX_QUESTION_LENGTH: z.coerce.number().int().positive(),

    // --- storage ---------------------------------------------------------------
    // The gateway writes exactly one collection, `visitors`, and reads none on
    // the request path. See ADR-0007.
    MONGODB_URI: z
      .string()
      .startsWith('mongodb', 'must be a mongodb:// or mongodb+srv:// connection string'),

    // --- cache -----------------------------------------------------------------
    ANSWER_CACHE_MAX: z.coerce.number().int().positive().default(500),
    ANSWER_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(3_600),
  })
  /**
   * A cross-field rule, which is why it lives on the object rather than on a
   * single key.
   *
   * The browser renders its character counter from CHAT_LIMITS.maxMessageChars.
   * If the gateway enforces a different number, a visitor watches a counter
   * saying 480/500 and still gets a 400 — a bug with no error message anywhere,
   * reported as "the chat is broken sometimes".
   */
  .refine((env) => env.MAX_QUESTION_LENGTH === CHAT_LIMITS.maxMessageChars, {
    path: ['MAX_QUESTION_LENGTH'],
    error: `must equal CHAT_LIMITS.maxMessageChars (${CHAT_LIMITS.maxMessageChars}) from @portfolio/contracts — the browser renders its character counter from that constant`,
  });

/** The shape the rest of the app sees: numbers as numbers, origins as an array. */
export type Env = z.infer<typeof envSchema>;

/**
 * Handed to ConfigModule.forRoot({ validate }). Nest calls it once, with the
 * merged .env + process.env, and uses whatever it returns as the config. It
 * must THROW to stop the boot — returning something falsy is not enough.
 *
 * Note what the return value does: because the schema coerces, ConfigService
 * ends up holding a number for GATEWAY_PORT rather than the original string.
 * Returning `raw` here instead would typecheck and quietly undo that.
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);

  if (!result.success) {
    // Raw ZodError prints as a wall of JSON. prettifyError gives the field
    // names and what was wrong — this message is the entire payoff of
    // validating at boot, so it is worth the one extra line.
    throw new Error(
      `Invalid environment configuration:\n\n${z.prettifyError(result.error)}\n` +
        `Checked ${Object.keys(envSchema.shape).length} variables. ` +
        `See .env.example for the full list.\n`,
    );
  }

  return result.data;
}
