import { z } from 'zod';

/**
 * What a browser may send to POST /api/visit.
 *
 * This endpoint takes data from an UNTRUSTED client and writes it to the
 * database, which makes it the most exposed surface in the gateway. Three
 * rules follow from that:
 *
 *   - whitelist every field (z.strictObject), so an unexpected key is
 *     rejected rather than stored
 *   - cap every array, so a client cannot grow one row without limit
 *   - never accept `country`. It is derived server-side from the request;
 *     a client-supplied value is just a claim.
 */

const LENS = z.enum(['recruiter', 'engineer', 'curious']);

/** `<section>.<sourceId>` — the same reference the eval set asserts on. */
const SOURCE_REF = z
  .string()
  .max(80)
  .regex(/^[a-z]+\.[a-z0-9-]+$/, 'must look like "<section>.<source-id>"');

export const visitEventSchema = z.strictObject({
  sessionId: z.uuid(),

  lens: LENS.optional(),
  lensChangedTo: z.array(LENS).max(10).optional(),

  // Origin only, never the full URL — a referring URL can carry a query
  // string, and query strings carry things people did not mean to share.
  referrer: z.string().max(200).optional(),

  bootSkipped: z.boolean().optional(),

  cardsOpened: z.array(SOURCE_REF).max(100).optional(),
  railsReached: z.array(z.string().max(40)).max(20).optional(),

  /**
   * The most valuable field on the site: what people actually want to know.
   * Capped at 50 to match the Mongo validator — enforced here so a client
   * gets a clean 400 rather than a validation exception from the driver.
   */
  questionsAsked: z
    .array(
      z.strictObject({
        text: z.string().min(1).max(500),
        tier: z.enum(['llm', 'retrieval', 'curated', 'refusal']).optional(),
        source: z.enum(['typed', 'suggested', 'card', 'footer']).optional(),
        citedSources: z.array(SOURCE_REF).max(10).optional(),
      }),
    )
    .max(50)
    .optional(),

  exitSection: z.string().max(40).optional(),
  maxScrollPct: z.number().int().min(0).max(100).optional(),
  durationMs: z.number().int().min(0).max(86_400_000).optional(),

  contactIntent: z.enum(['role', 'project', 'question', 'other']).optional(),
  contactClicked: z.boolean().optional(),
});

export type VisitEvent = z.infer<typeof visitEventSchema>;
