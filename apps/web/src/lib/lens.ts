/**
 * "Who's asking?" — three ways into the same content.
 *
 * Borrowed from the profile picker in a streaming interface, but it has to
 * earn its place rather than be theatre: each lens reorders the rails AND
 * changes what the assistant suggests, so the choice is visible in the two
 * places a visitor actually looks.
 */
export type LensId = 'recruiter' | 'engineer' | 'curious';

export interface Lens {
  id: LensId;
  label: string;
  tagline: string;
  mark: string;
  /** Rail ids, in the order this lens cares about them. */
  order: string[];
  questions: string[];
}

export const LENSES: Lens[] = [
  {
    id: 'recruiter',
    label: 'Hiring',
    tagline: 'Experience first, then the evidence',
    mark: '◆',
    order: ['work', 'stack', 'built', 'background'],
    questions: [
      'How many years of experience does he have?',
      'Has he worked on anything with regulatory requirements?',
      'Is he open to new opportunities?',
      'What is he strongest at?',
    ],
  },
  {
    id: 'engineer',
    label: 'Engineering',
    tagline: 'What he built and how it works',
    mark: '◈',
    order: ['built', 'stack', 'work', 'background'],
    questions: [
      'How does this chatbot work?',
      'Tell me about a hard technical decision he has made',
      'What databases does he know?',
      'What is his experience with AI?',
    ],
  },
  {
    id: 'curious',
    label: 'Just looking',
    tagline: 'The story, in his own words',
    mark: '◇',
    order: ['built', 'work', 'background', 'stack'],
    questions: [
      'What kind of engineer is he?',
      'Why does he want to move to Germany?',
      'What has he won?',
      'What research has he published?',
    ],
  },
];

export const lensById = new Map(LENSES.map((l) => [l.id, l]));
const STORAGE_KEY = 'portfolio.lens';

export function rememberLens(id: LensId) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Private browsing, blocked storage. The lens simply is not remembered.
  }
}

export function recallLens(): LensId | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v && lensById.has(v as LensId) ? (v as LensId) : null;
  } catch {
    return null;
  }
}
