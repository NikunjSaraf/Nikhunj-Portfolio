import type { ContentSection } from '@portfolio/contracts';
import {
  awards,
  certifications,
  duration,
  education,
  experience,
  formatRange,
  projects,
  publications,
  skillsByCategory,
  skillById,
} from './resume';
import { SKILL_CATEGORY_LABELS } from '@portfolio/contracts';

/**
 * Everything on the page is a Card in a Rail.
 *
 * The browse metaphor only works if every kind of content reduces to the same
 * shape — a poster with a title, a line of context and a detail view behind
 * it. Flattening experience, projects, skills and background into one type is
 * what lets one component render all of them, and what makes "ask about this"
 * work the same everywhere.
 */
export interface CardDetail {
  heading: string;
  body?: string;
  bullets?: string[];
  tags?: string[];
}

export interface Card {
  id: string;
  /** `<section>.<sourceId>` — the same reference the eval set asserts on. */
  ref: string;
  section: ContentSection;
  kicker: string;
  title: string;
  subtitle?: string;
  meta?: string;
  /** Shown on the poster face. Kept short; the detail view carries the rest. */
  blurb: string;
  accent: 'accent' | 'mint' | 'violet' | 'amber';
  live?: boolean;
  detail: CardDetail[];
  tags?: string[];
  links?: Array<{ label: string; url: string }>;
  /** Seeded into the assistant when someone asks about this card. */
  prompts: string[];
}

export interface Rail {
  id: string;
  title: string;
  caption: string;
  cards: Card[];
}

const names = (ids?: string[]) => (ids ?? []).map((id) => skillById.get(id)?.name ?? id);

/**
 * Poster titles are one line at 320px. Legal suffixes and parenthetical
 * trading names carry no information a visitor wants and cost a whole line,
 * so they are dropped from the face. The full name survives in the detail
 * view and in everything the assistant reads.
 */
const shortCompany = (name: string) =>
  name
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\s+(Pvt\.?|Private)?\s*(Ltd\.?|Limited|Inc\.?|LLC|GmbH)\.?$/i, '')
    .trim();

function experienceCards(): Card[] {
  return experience.map((e) => ({
    id: e.id,
    ref: `experience.${e.id}`,
    section: 'experience' as const,
    kicker: e.endDate === null ? 'Current' : formatRange(e.startDate, e.endDate),
    title: shortCompany(e.company),
    subtitle: e.role,
    meta: duration(e.startDate, e.endDate),
    blurb: e.summary.split('. ')[0] + '.',
    accent: e.endDate === null ? 'mint' : 'accent',
    live: e.endDate === null,
    tags: names(e.skills).slice(0, 10),
    detail: [
      { heading: 'The role', body: e.summary },
      ...(e.highlights?.length ? [{ heading: 'What I did', bullets: e.highlights }] : []),
      ...(e.story ? [{ heading: 'Context', body: e.story }] : []),
      ...(e.skills?.length ? [{ heading: 'Stack', tags: names(e.skills) }] : []),
    ],
    prompts: [
      `What did he do at ${shortCompany(e.company)}?`,
      `What was the hardest part of the ${e.role} role?`,
    ],
  }));
}

function projectCards(): Card[] {
  return projects.map((p) => ({
    id: p.id,
    ref: `project.${p.id}`,
    section: 'project' as const,
    kicker: p.status === 'active' ? 'Building now' : 'Shipped',
    title: p.name,
    subtitle: p.tagline,
    meta: p.role,
    blurb: p.summary.split('. ')[0] + '.',
    accent: p.status === 'active' ? 'mint' : 'violet',
    live: p.status === 'active',
    tags: names(p.skills).slice(0, 10),
    links: p.links?.map((l) => ({ label: l.label, url: l.url })),
    detail: [
      { heading: 'What it is', body: p.summary },
      ...(p.story ? [{ heading: 'Why I built it', body: p.story }] : []),
      ...(p.highlights?.length ? [{ heading: 'Highlights', bullets: p.highlights }] : []),
      ...(p.skills?.length ? [{ heading: 'Built with', tags: names(p.skills) }] : []),
    ],
    prompts: [`Tell me about ${p.name}`, `What was hard about building ${p.name}?`],
  }));
}

function skillCards(): Card[] {
  return skillsByCategory().map(([cat, list]) => {
    const featured = list.filter((s) => s.featured);
    const strongest = [...list].sort(
      (a, b) => (b.yearsOfExperience ?? 0) - (a.yearsOfExperience ?? 0),
    );
    return {
      id: cat,
      ref: `skill.${cat}`,
      section: 'skill' as const,
      kicker: `${list.length} ${list.length === 1 ? 'entry' : 'entries'}`,
      title: SKILL_CATEGORY_LABELS[cat],
      subtitle: (featured.length ? featured : strongest)
        .slice(0, 3)
        .map((s) => s.name)
        .join(' · '),
      blurb: list
        .slice(0, 6)
        .map((s) => s.name)
        .join(', '),
      accent: 'accent' as const,
      tags: list.map((s) => s.name),
      detail: [
        {
          heading: SKILL_CATEGORY_LABELS[cat],
          bullets: list.map((s) =>
            s.context
              ? `${s.name}${s.level ? ` — ${s.level}` : ''}. ${s.context}`
              : `${s.name}${s.level ? ` — ${s.level}` : ''}`,
          ),
        },
      ],
      prompts: [
        `What ${SKILL_CATEGORY_LABELS[cat].toLowerCase()} does he know?`,
        `Where has he used ${list[0]?.name}?`,
      ],
    };
  });
}

function backgroundCards(): Card[] {
  const cards: Card[] = [];

  for (const e of education) {
    cards.push({
      id: e.id,
      ref: `education.${e.id}`,
      section: 'education',
      kicker: formatRange(e.startDate, e.endDate),
      title: `${e.degree} ${e.field ?? ''}`.trim(),
      subtitle: e.institution,
      meta: e.grade,
      blurb: e.grade ?? e.institution,
      accent: 'accent',
      detail: [
        { heading: e.institution, body: e.grade },
        ...(e.highlights?.length ? [{ heading: 'Notes', bullets: e.highlights }] : []),
      ],
      prompts: ['What did he study?', 'How did he do at university?'],
    });
  }

  for (const p of publications) {
    cards.push({
      id: p.id,
      ref: `publication.${p.id}`,
      section: 'publication',
      kicker: 'Published paper',
      title: p.title,
      subtitle: p.venue,
      meta: p.date,
      blurb: p.abstract?.split('. ')[0] + '.' || (p.venue ?? ''),
      accent: 'violet',
      detail: [
        { heading: 'Abstract', body: p.abstract },
        { heading: 'Published in', body: `${p.venue ?? ''} · ${p.date}` },
      ],
      prompts: ['What research has he published?', 'What was the paper about?'],
    });
  }

  for (const a of awards) {
    cards.push({
      id: a.id,
      ref: `award.${a.id}`,
      section: 'award',
      kicker: 'Award',
      title: a.title,
      subtitle: a.issuer,
      meta: a.date,
      blurb: a.description ?? '',
      accent: 'amber',
      detail: [{ heading: a.title, body: a.description }],
      prompts: ['What has he won?', `Tell me about ${a.title}`],
    });
  }

  if (certifications.length) {
    cards.push({
      id: 'certifications',
      ref: 'certification.certifications',
      section: 'certification',
      kicker: `${certifications.length} certifications`,
      title: 'Certifications',
      subtitle: certifications.map((c) => c.issuer).join(' · '),
      blurb: certifications.map((c) => c.name).join(', '),
      accent: 'accent',
      detail: [
        {
          heading: 'Certifications',
          bullets: certifications.map((c) => `${c.name} — ${c.issuer}, ${c.issuedAt}`),
        },
      ],
      prompts: ['What certifications does he have?'],
    });
  }

  return cards;
}

export const rails: Rail[] = [
  {
    id: 'work',
    title: 'Where he has worked',
    caption: 'Four companies, six years, mostly where mistakes are expensive',
    cards: experienceCards(),
  },
  {
    id: 'built',
    title: 'Things he has built',
    caption: 'Including the one you are looking at',
    cards: projectCards(),
  },
  {
    id: 'stack',
    title: 'What he works with',
    caption: 'Self-assessed, deliberately conservative',
    cards: skillCards(),
  },
  {
    id: 'background',
    title: 'Background',
    caption: 'Degree, paper, awards',
    cards: backgroundCards(),
  },
];

export const allCards = rails.flatMap((r) => r.cards);
export const cardById = new Map(allCards.map((c) => [c.ref, c]));
