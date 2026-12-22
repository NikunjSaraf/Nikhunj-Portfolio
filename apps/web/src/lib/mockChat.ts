import type { AnswerTier, Citation, ChatResponse } from '@portfolio/contracts';
import { mockChunks, type MockChunk } from './chunks';
import { profile } from './resume';

/**
 * A stand-in for the AI service, running entirely in the browser.
 *
 * Why it exists: the UI has to be designed and reviewed before the backend is
 * written, and a chat interface cannot be judged from static mockups. It needs
 * to answer, stream, cite, and refuse.
 *
 * What it is NOT: real retrieval. Scoring here is word overlap with a small
 * boost for title matches. There are no embeddings, no hybrid search, no
 * fusion and no reranking. Expect it to miss questions the real system will
 * answer, especially paraphrases — that gap IS the value of the real pipeline,
 * and the UI must look right in both cases.
 *
 * What it reproduces faithfully, because the UI depends on it:
 *   - the four answer tiers and when each is reached
 *   - citations with the section and anchor the UI scrolls to
 *   - refusal for contact details, injection, and off-topic questions
 *   - token-by-token streaming, including its timing
 */

const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'he',
  'she',
  'they',
  'his',
  'her',
  'him',
  'their',
  'you',
  'your',
  'i',
  'me',
  'my',
  'we',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'with',
  'about',
  'from',
  'by',
  'as',
  'it',
  'its',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'can',
  'could',
  'would',
  'should',
  'will',
  'what',
  'which',
  'who',
  'whom',
  'whose',
  'when',
  'where',
  'why',
  'how',
  'any',
  'some',
  'tell',
  'me',
  'know',
  'much',
  'many',
  'that',
  'this',
  'there',
  'here',
  'us',
  'so',
]);

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/* --------------------------------------------------------------------------
   Guards. These run BEFORE retrieval, which mirrors the real design: a
   refusal must not depend on what retrieval happens to return.
   -------------------------------------------------------------------------- */

const CONTACT_PATTERNS = [
  /\b(e-?mail|mail\s*(id|address)|gmail)\b/i,
  /\bphone|mobile|whatsapp|contact\s*(number|details|info)|number\b/i,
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
  nothing:
    "I couldn't find anything relevant to that in Nikhunj's resume. Try rephrasing, or ask about a specific role, project or technology.",
};

function guard(q: string): keyof typeof REFUSALS | null {
  const trimmed = q.trim();
  if (trimmed.length < 3 || !/[a-z0-9]/i.test(trimmed)) return 'empty';
  if (INJECTION_PATTERNS.some((r) => r.test(q))) return 'injection';
  if (CONTACT_PATTERNS.some((r) => r.test(q))) return 'contact';
  if (OUT_OF_SCOPE_PATTERNS.some((r) => r.test(q))) return 'scope';
  if (FALSE_PREMISE_PATTERNS.some((r) => r.test(q))) return 'premise';
  return null;
}

/* --------------------------------------------------------------------------
   Retrieval
   -------------------------------------------------------------------------- */

function score(chunk: MockChunk, terms: string[]): number {
  let s = 0;
  const title = chunk.title.toLowerCase();
  for (const t of terms) {
    if (chunk.haystack.includes(t)) s += 1;
    // A term in the contextual header is stronger evidence than one buried in
    // the body — a crude stand-in for what the real reranker does properly.
    if (title.includes(t)) s += 1.5;
  }
  return s / Math.max(terms.length, 1);
}

/**
 * The floor a passage must clear to be worth answering from.
 *
 * Measured, not guessed. Scored every question in `data/eval/questions.json`
 * against this corpus:
 *
 *   lowest ANSWER-expected question that retrieves  0.500
 *   "What was his 2nd company name?"                0.333
 *
 * The old floor of 0.25 let that second one through, and the preview told a
 * visitor his second company was a paragraph about databases — one term of
 * three matched ("name", in "named dense and sparse vectors"), in exactly one
 * chunk. At 0.45 the answerable set is untouched (24/25, same as before) and
 * five more questions correctly refuse.
 *
 * A preview that declines reads as honest. A fluent wrong answer reads as a
 * broken product, and this preview is what a recruiter sees when no backend is
 * configured. The real service has a refusal tier for the same reason.
 */
const MIN_SCORE = 0.45;

function retrieve(q: string, topK = 4): Array<{ chunk: MockChunk; score: number }> {
  const terms = tokenize(q);
  if (terms.length === 0) return [];
  return mockChunks
    .map((chunk) => ({ chunk, score: score(chunk, terms) }))
    .filter((r) => r.score > MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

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
function compose(q: string, hits: Array<{ chunk: MockChunk; score: number }>): string {
  const first = hits[0]!.chunk;
  const body = first.text.split('\n').slice(1).join(' ').trim();

  const lead = /^(who|what)\s/i.test(q.trim()) ? '' : 'Based on his resume: ';

  let answer = lead + body;

  if (hits.length > 1) {
    const second = hits[1]!.chunk;
    const extra = second.text.split('\n').slice(1).join(' ').trim();
    if (extra && extra.length > 40) {
      answer += `\n\n${extra.slice(0, 420)}${extra.length > 420 ? '…' : ''}`;
    }
  }
  return answer;
}

export function answer(question: string): ChatResponse {
  const started = performance.now();
  const refusal = guard(question);

  if (refusal) {
    return {
      tier: 'refusal',
      answer: REFUSALS[refusal]!,
      citations: [],
      latencyMs: Math.round(performance.now() - started),
    };
  }

  const hits = retrieve(question);
  if (hits.length === 0) {
    return {
      tier: 'refusal',
      answer: REFUSALS.nothing!,
      citations: [],
      latencyMs: Math.round(performance.now() - started),
    };
  }

  const citations = hits.map((h) => toCitation(h.chunk, h.score));
  const top = hits[0]!;

  // A strong FAQ match returns the curated answer verbatim — this is tier 3,
  // and it is reached by the same retrieval path with a filter, not by a
  // separate lookup table.
  if (top.chunk.isCurated && top.score > 0.5) {
    return {
      tier: 'curated',
      answer: top.chunk.curatedAnswer!,
      citations,
      latencyMs: Math.round(performance.now() - started),
    };
  }

  return {
    tier: 'llm',
    answer: compose(question, hits),
    citations,
    latencyMs: Math.round(performance.now() - started),
    model: 'mock-local',
  };
}

/** Questions offered as starting points. Drawn from the real eval set. */
export const SUGGESTED_QUESTIONS = [
  'What kind of engineer is he?',
  'Has he worked on anything with regulatory requirements?',
  'What databases does he know?',
  'What is his experience with AI?',
  'What projects has he built?',
  "What's his phone number?",
];

export const ASSISTANT_GREETING = `Ask me anything about ${profile.name.split(' ')[0]}'s work — his roles, the things he has built, or how he approaches engineering. I answer from his resume and nothing else.`;
