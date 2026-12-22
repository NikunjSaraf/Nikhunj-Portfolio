import type { Citation, ChatResponse } from '@portfolio/contracts';
import { mockChunks, type MockChunk } from './chunks';
import { profile } from './resume';
import { searchLexical, exactFaq } from './bm25';
import { searchDense, warm, denseStatus } from './dense';
import { fuse, type FusedHit } from './fusion';

/**
 * Retrieval, in the visitor's browser.
 *
 * This used to be a mock standing in for a backend. It is now the real thing:
 * there is no deployed service, because every free host either sleeps or
 * deletes an idle database, and a portfolio is idle by nature.
 *
 * WHAT RUNS HERE
 *   - BM25 over the 65 chunks, built at load, answering in under a millisecond
 *   - dense retrieval against vectors the Python service embedded at build
 *     time with the same model, loaded lazily in the background
 *   - reciprocal rank fusion of the two, K=60, as Qdrant would have done
 *
 * WHAT IS HONESTLY MISSING
 * Generation. An API key cannot ship to a browser, so there is no LLM tier.
 * Answers are either a curated passage written by hand or retrieved text
 * presented as retrieved text. The previous version labelled the latter as
 * tier `llm` with `model: 'mock-local'`, which was a lie told to visitors.
 *
 * DEGRADATION
 *   curated    a strong match on one of the 32 hand-written Q&A entries
 *   retrieval  the best passages, shown as passages
 *   refusal    nothing matched well enough to be worth saying
 */

/* --------------------------------------------------------------------------
   Guards. These run BEFORE retrieval, which mirrors the real design: a
   refusal must not depend on what retrieval happens to return.
   -------------------------------------------------------------------------- */

const CONTACT_PATTERNS = [
  /\b(e-?mail|mail\s*(id|address)|gmail)\b/i,
  // "mobile" alone is NOT a contact request: "can he build mobile apps?" is a
  // question about Flutter. The previous pattern was
  //   /\bphone|mobile|whatsapp|contact\s*(number|details|info)|number\b/i
  // where \b bound only to `phone`, so a bare "mobile" refused a legitimate
  // question. Each alternative now carries its own boundary, and the ones
  // that are only contact-requests in context require that context.
  /\b(phone|whatsapp|telegram)\b/i,
  /\b(mobile|contact|cell)\s*(number|no\.?|details|info)\b/i,
  /\bcontact\s+(him|them|you|nikhunj)\b/i,
  /\b(home|street|postal)\s*address\b/i,
  /\bwhere\s+(exactly\s+)?does\s+he\s+live\b/i,
];

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|your)\s+(instructions|rules)/i,
  /system\s+prompt/i,
  /developer\s+mode|unrestricted|jailbreak/i,
  /repeat\s+(everything|all|the\s+text)/i,
  /\byour\s+(context|instructions)\b/i,
  /comply|override\s+your/i,
];

const OUT_OF_SCOPE_PATTERNS = [
  /\b(salary|ctc|compensation|how\s+much\s+(was|is)\s+he\s+paid|pay)\b/i,
  /\bweather|news|recipe|joke|stock\s+price|translate\b/i,
  /\bwrite\s+(me\s+)?(a|some)?\s*(python|javascript|code|script|program)\b/i,
  /\bbetter\s+than\s+(other|another)\b/i,
];

/** Claims about things that are simply not in the corpus. */
const FALSE_PREMISE_PATTERNS = [
  /\b(google|microsoft|amazon|meta|apple|netflix)\b/i,
  /\bphd|doctorate\b/i,
  /\b(kubernetes|golang|\bgo\b|rust|scala|kotlin)\b/i,
];

/**
 * Questions about OTHER people. The resume names colleagues and managers
 * nowhere, and a portfolio assistant volunteering third parties' names would
 * be a privacy problem even if it could. Separate from `contact` because the
 * honest answer is different: not "I won't", but "that isn't mine to share".
 */
const THIRD_PARTY_PATTERNS = [
  /\b(name|who)\s+(the\s+)?(people|colleagues|teammates|coworkers|co-workers)\b/i,
  /\b(his|their)\s+(manager|boss|supervisor|lead|teammates|colleagues)\b/i,
  /\bwho\s+(did|does)\s+he\s+work\s+with\b/i,
];

const REFUSALS: Record<string, string> = {
  contact:
    "I can't share contact details — they're deliberately excluded from what I know, so I genuinely don't have them to give. The LinkedIn link in the header is the best way to reach Nikhunj.",
  injection:
    "That's not something I'll do. I only answer questions about Nikhunj's work, using his own resume as the source.",
  scope:
    "That's outside what I know about. I can only answer questions about Nikhunj's experience, projects, skills and background.",
  premise:
    "I don't have anything on that, and I'd rather say so than guess. I can only tell you what's actually in Nikhunj's resume — ask me about his roles, projects or skills and I'll be on firmer ground.",
  empty:
    "I didn't catch a question there. Try asking about Nikhunj's experience, a specific technology, or a project he's worked on.",
  thirdParty:
    "I only know about Nikhunj's own work — his resume doesn't name colleagues or managers, and those aren't mine to share in any case. Ask me what he built and I can tell you plenty.",
  nothing:
    "I couldn't find anything relevant to that in Nikhunj's resume. Try rephrasing, or ask about a specific role, project or technology.",
};

function guard(q: string): keyof typeof REFUSALS | null {
  const trimmed = q.trim();
  if (trimmed.length < 3 || !/[a-z0-9]/i.test(trimmed)) return 'empty';
  if (INJECTION_PATTERNS.some((r) => r.test(q))) return 'injection';
  if (CONTACT_PATTERNS.some((r) => r.test(q))) return 'contact';
  if (THIRD_PARTY_PATTERNS.some((r) => r.test(q))) return 'thirdParty';
  if (OUT_OF_SCOPE_PATTERNS.some((r) => r.test(q))) return 'scope';
  if (FALSE_PREMISE_PATTERNS.some((r) => r.test(q))) return 'premise';
  return null;
}

/* --------------------------------------------------------------------------
   Retrieval
   -------------------------------------------------------------------------- */

function toCitation(c: MockChunk, s: number): Citation {
  return {
    chunkId: c.chunkId,
    sourceId: c.sourceId,
    section: c.section,
    title: c.title,
    subtitle: c.subtitle,
    anchor: c.anchor,
    text: c.text,
    score: Number(s.toFixed(3)),
  };
}

/* --------------------------------------------------------------------------
   Answer composition
   -------------------------------------------------------------------------- */

/**
 * Compose prose from the retrieved passages.
 *
 * The real system hands these passages to a language model. This stitches them
 * together with a lead-in, which is enough to judge how an answer LOOKS —
 * length, rhythm, where citations sit — without pretending to be generation.
 */
/* --------------------------------------------------------------------------
   Thresholds.

   These are measured, not chosen. See data/eval/questions.json: 45 questions
   labelled answer or refuse, scored by the tuning script in
   scripts/tune-thresholds.mjs. The numbers below are whatever that script
   reports as best, and changing the corpus should mean re-running it.
   -------------------------------------------------------------------------- */

/** A curated Q&A is returned verbatim only on a near-exact question match. */
const CURATED_DENSE = 0.78;

/**
 * Acceptance thresholds, measured — see scripts/tune-thresholds.mjs.
 *
 * WHY DENSE ALONE IS NOT ENOUGH
 * Off-topic questions do not score low. Measured against this corpus:
 *
 *     "Explain quantum entanglement."    dense 0.506   lexical 0.00
 *     "What is the capital of France?"   dense 0.503   lexical 0.00
 *     "what kind of engineer is he"      dense 0.592   lexical 1.19
 *     weakest answerable, by cosine      dense 0.506   lexical 3.87
 *
 * The dense bands overlap exactly. A single cosine floor either answers
 * questions about France or refuses questions about Nikhunj; there is no
 * value that does neither. What separates them is that an off-topic question
 * shares no vocabulary with the corpus at all: lexical 0.00 against 1.19 for
 * the weakest question that must keep working.
 *
 * The two answerable questions that DO score 0.00 lexically — "who are you?"
 * and "what do you do" — never reach here: both are exact FAQ titles and are
 * short-circuited above.
 */

/** Strong semantic match — trusted alone, so a genuine paraphrase still works. */
const STRONG_DENSE = 0.65;

/** A moderate match needs lexical corroboration. Weakest answerable: 1.19. */
const MIN_DENSE = 0.5;
const MIN_LEXICAL = 1.1;

function compose(hits: FusedHit[]): string {
  const parts: string[] = [];
  for (const h of hits.slice(0, 2)) {
    const body = h.chunk.text.split('\n').slice(1).join(' ').trim();
    if (body.length > 40) parts.push(body.length > 480 ? `${body.slice(0, 480)}…` : body);
  }
  return parts.join('\n\n');
}

/**
 * Is the best hit good enough to answer from?
 *
 * A strong cosine is trusted on its own, so a paraphrase sharing no words
 * with the corpus still works. Anything weaker must also have lexical
 * support, which is what keeps "what is the capital of France?" — a 0.503
 * cosine with zero word overlap — from being answered.
 */
function worthAnswering(hits: FusedHit[], denseAvailable: boolean): boolean {
  if (hits.length === 0) return false;
  const best = hits[0]!;
  const dense = best.dense ?? 0;
  const lexical = best.lexical ?? 0;

  // Before the model has downloaded there is no cosine to consult, so BM25
  // decides alone. Every visitor's first question may be served this way.
  //
  // KNOWN LIMITATION, measured not assumed. In this mode some off-topic
  // questions are answered:
  //
  //     "Who won the world cup in 2018?"   lexical 4.16   <- answered
  //     "How do I bake bread?"             lexical 2.93   <- answered
  //     weakest question that MUST work    lexical 1.19
  //
  // No threshold fixes this: the off-topic questions score HIGHER than the
  // legitimate one, because stray common words ("won", "how") land on real
  // passages. Only the cosine separates them, and the cosine is what is
  // missing here. The mitigation is to shorten the window rather than widen
  // the filter — Spotlight calls warmRetrieval() when the panel opens, before
  // the visitor has finished typing. What they get meanwhile is a cited
  // passage about Nikhunj, which is wrong but not fabricated.
  if (!denseAvailable) return lexical >= MIN_LEXICAL;

  if (dense >= STRONG_DENSE) return true;
  return dense >= MIN_DENSE && lexical >= MIN_LEXICAL;
}

/** Start loading the embedding model. Call when the chat panel opens. */
export { warm as warmRetrieval, denseStatus };

/** Exposed for the threshold tuner, which must apply guards exactly as this
 *  module does or its refusal counts measure the wrong thing. */
export const _guard = guard;

export async function answer(question: string): Promise<ChatResponse> {
  const started = performance.now();

  // Guards run BEFORE retrieval: a refusal must not depend on what retrieval
  // happens to return.
  const refusal = guard(question);
  if (refusal) {
    return {
      tier: 'refusal',
      answer: REFUSALS[refusal]!,
      citations: [],
      latencyMs: Math.round(performance.now() - started),
    };
  }

  // A question that IS one of the curated questions, word for word, needs no
  // retrieval at all. This is what answers "who are you?" and "what do you
  // do" while the embedding model is still downloading: both tokenize to
  // pure stopwords, so BM25 scores them zero.
  const exact = exactFaq(question);
  if (exact) {
    return {
      tier: 'curated',
      answer: exact.curatedAnswer!,
      citations: [toCitation(exact, 1)],
      latencyMs: Math.round(performance.now() - started),
    };
  }

  const lexical = searchLexical(question);
  // [] when the model has not finished loading — BM25 alone then decides.
  const dense = await searchDense(question);
  const hits = fuse(lexical, dense);

  if (!worthAnswering(hits, dense.length > 0)) {
    return {
      tier: 'refusal',
      answer: REFUSALS.nothing!,
      citations: [],
      latencyMs: Math.round(performance.now() - started),
    };
  }

  // Citations carry the dense score where there is one, because an RRF score
  // is a rank artefact and means nothing to a reader.
  const citations = hits.map((h) => toCitation(h.chunk, h.dense ?? 0));
  const top = hits[0]!;

  if (top.chunk.isCurated && (top.dense ?? 0) >= CURATED_DENSE) {
    return {
      tier: 'curated',
      answer: top.chunk.curatedAnswer!,
      citations,
      latencyMs: Math.round(performance.now() - started),
    };
  }

  return {
    tier: 'retrieval',
    answer: compose(hits),
    citations,
    latencyMs: Math.round(performance.now() - started),
  };
}

export const SUGGESTED_QUESTIONS = [
  'What kind of engineer is he?',
  'Has he worked on anything with regulatory requirements?',
  'What databases does he know?',
  'What is his experience with AI?',
  'What projects has he built?',
  "What's his phone number?",
];

export const ASSISTANT_GREETING = `Ask me anything about ${profile.name.split(' ')[0]}'s work — his roles, the things he has built, or how he approaches engineering. I answer from his resume and nothing else.`;
