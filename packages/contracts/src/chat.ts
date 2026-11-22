/**
 * Chat API — request, streamed events, and the answer envelope.
 */

/**
 * Which tier produced an answer. This is the three-tier degradation strategy
 * made visible: the UI renders a different badge for each, so a visitor is
 * never misled about where an answer came from.
 *
 * - `llm`       a written answer, grounded in retrieved chunks
 * - `retrieval` the retrieved passages themselves, shown directly, because the
 *               language model was unavailable
 * - `curated`   a pre-written answer from the FAQ, the last resort before
 *               refusing
 * - `refusal`   deliberately declined: out of scope, a contact detail, an
 *               injected instruction, or nothing relevant was found
 */
export type AnswerTier = 'llm' | 'retrieval' | 'curated' | 'refusal';

/** Section of the resume a chunk came from. Mirrors `chunks.section` in Mongo. */
export type ContentSection =
  | 'profile'
  | 'experience'
  | 'project'
  | 'skill'
  | 'education'
  | 'publication'
  | 'award'
  | 'certification'
  | 'faq';

/**
 * A single retrieved passage, as shown under an answer.
 *
 * `anchor` lets the UI scroll the page to the section the answer came from,
 * which is what makes a citation useful rather than decorative.
 */
export interface Citation {
  chunkId: string;
  sourceId: string;
  section: ContentSection;
  title: string;
  subtitle?: string;
  anchor?: string;
  /** The passage itself. Shown expanded in `retrieval` tier, collapsed otherwise. */
  text: string;
  /** Fused retrieval score. Present for debugging; the UI does not display it. */
  score?: number;
}

export interface ChatRequest {
  message: string;
  /** Opaque id for grouping turns. The browser generates it; it is not a user id. */
  sessionId: string;
}

/** Server-sent event names. The gateway relays these verbatim from the AI service. */
export const ChatEvent = {
  /** Retrieval finished; citations are known before the first token arrives. */
  Sources: 'sources',
  /** One chunk of answer text. */
  Token: 'token',
  /** Terminal success event, carrying the final envelope. */
  Done: 'done',
  /** Terminal failure event. The UI shows `message`, never a stack trace. */
  Error: 'error',
} as const;

export type ChatEventName = (typeof ChatEvent)[keyof typeof ChatEvent];

export interface SourcesEvent {
  tier: AnswerTier;
  citations: Citation[];
}

export interface TokenEvent {
  text: string;
}

export interface DoneEvent {
  tier: AnswerTier;
  /** The complete answer, so a client that missed tokens can still render it. */
  answer: string;
  citations: Citation[];
  latencyMs: number;
  /** Absent on non-`llm` tiers, which is how a client can tell them apart. */
  model?: string;
}

export interface ErrorEvent {
  /** Safe to render. Never contains internal detail. */
  message: string;
  code?: 'rate_limited' | 'too_long' | 'unavailable' | 'bad_request';
}

/** Non-streaming reply shape, used by the mock transport and by tests. */
export interface ChatResponse {
  tier: AnswerTier;
  answer: string;
  citations: Citation[];
  latencyMs: number;
  model?: string;
}

/**
 * Input limits, enforced by the gateway and mirrored in the UI so a visitor is
 * stopped by a character counter rather than by a 400.
 */
export const CHAT_LIMITS = {
  maxMessageChars: 500,
  minMessageChars: 2,
} as const;
