import type { Citation, ContentSection } from '@portfolio/contracts';
import {
  awards,
  certifications,
  education,
  experience,
  faq,
  formatRange,
  profile,
  projects,
  publications,
  skills,
} from './resume';
import { SKILL_CATEGORY_LABELS } from '@portfolio/contracts';

/**
 * A browser-side approximation of the real chunker in `apps/ai-service`.
 *
 * It exists so the UI can be designed and reviewed against realistic citations
 * before the backend is written. It follows the same two rules that matter for
 * layout — one chunk per source item, and a contextual header on every chunk —
 * but it does no token counting, no prose splitting and no overlap. The real
 * pipeline is the authority; this is a stand-in with the same SHAPE.
 *
 * `profile.contact` is not read here either. The exclusion is in both places on
 * purpose: the mock must not be able to demonstrate a leak the real system
 * cannot produce.
 */
export interface MockChunk extends Citation {
  /** Lowercased text + header, precomputed for the naive scorer. */
  haystack: string;
  isCurated: boolean;
  curatedAnswer?: string;
}

function chunk(
  section: ContentSection,
  sourceId: string,
  ordinal: number,
  title: string,
  body: string,
  opts: { subtitle?: string; anchor?: string; curatedAnswer?: string } = {},
): MockChunk {
  const text = `${title}\n${body}`.trim();
  return {
    chunkId: `${section}.${sourceId}#${ordinal}`,
    sourceId,
    section,
    title,
    subtitle: opts.subtitle,
    anchor: opts.anchor,
    text,
    haystack: text.toLowerCase(),
    isCurated: Boolean(opts.curatedAnswer),
    curatedAnswer: opts.curatedAnswer,
  };
}

function build(): MockChunk[] {
  const out: MockChunk[] = [];

  // --- profile ------------------------------------------------------------
  out.push(
    chunk('profile', 'profile', 0, `About ${profile.name} — ${profile.headline}`, profile.summary, {
      anchor: 'about',
    }),
  );
  if (profile.story) {
    // The real pipeline splits long prose; here one paragraph is one chunk,
    // which keeps citations readable without pretending to be the real thing.
    profile.story.split('\n\n').forEach((para, i) => {
      out.push(
        chunk('profile', 'profile', i + 1, `About ${profile.name} — background`, para, {
          anchor: 'about',
        }),
      );
    });
  }

  // --- experience ---------------------------------------------------------
  for (const e of experience) {
    const header = `Experience — ${e.role} at ${e.company}`;
    const sub = formatRange(e.startDate, e.endDate);
    out.push(
      chunk('experience', e.id, 0, `${header} (${sub})`, e.summary, {
        subtitle: sub,
        anchor: `experience-${e.id}`,
      }),
    );
    if (e.highlights?.length) {
      out.push(
        chunk('experience', e.id, 1, `${header} — achievements`, e.highlights.join('\n'), {
          subtitle: sub,
          anchor: `experience-${e.id}`,
        }),
      );
    }
    if (e.story) {
      out.push(
        chunk('experience', e.id, 2, `${header} — context`, e.story, {
          subtitle: sub,
          anchor: `experience-${e.id}`,
        }),
      );
    }
  }

  // --- projects -----------------------------------------------------------
  for (const p of projects) {
    const header = `Project — ${p.name}`;
    out.push(
      chunk('project', p.id, 0, header, `${p.tagline}\n${p.summary}`, {
        subtitle: p.status,
        anchor: `project-${p.id}`,
      }),
    );
    if (p.highlights?.length) {
      out.push(
        chunk('project', p.id, 1, `${header} — highlights`, p.highlights.join('\n'), {
          anchor: `project-${p.id}`,
        }),
      );
    }
    if (p.story) {
      out.push(
        chunk('project', p.id, 2, `${header} — context`, p.story, { anchor: `project-${p.id}` }),
      );
    }
  }

  // --- skills: one chunk per CATEGORY, not per skill ----------------------
  const byCat = new Map<string, typeof skills>();
  for (const s of skills) {
    byCat.set(s.category, [...(byCat.get(s.category) ?? []), s]);
  }
  for (const [cat, list] of byCat) {
    const label = SKILL_CATEGORY_LABELS[cat as keyof typeof SKILL_CATEGORY_LABELS] ?? cat;
    out.push(
      chunk(
        'skill',
        cat,
        0,
        `Skills — ${label}`,
        list
          .map((s) => `${s.name}${s.level ? ` (${s.level})` : ''}: ${s.context ?? ''}`)
          .join('\n'),
        { anchor: 'skills' },
      ),
    );
  }

  // --- the rest -----------------------------------------------------------
  for (const e of education) {
    out.push(
      chunk(
        'education',
        e.id,
        0,
        `Education — ${e.degree} ${e.field ?? ''}, ${e.institution}`,
        [formatRange(e.startDate, e.endDate), e.grade, ...(e.highlights ?? [])]
          .filter(Boolean)
          .join('\n'),
        { anchor: 'education' },
      ),
    );
  }
  for (const p of publications) {
    out.push(
      chunk(
        'publication',
        p.id,
        0,
        `Publication — ${p.title} (${p.venue ?? ''})`,
        [p.date, p.abstract].filter(Boolean).join('\n'),
        { anchor: 'education' },
      ),
    );
  }
  for (const a of awards) {
    out.push(
      chunk('award', a.id, 0, `Award — ${a.title}, ${a.issuer ?? ''}`, a.description ?? '', {
        anchor: 'education',
      }),
    );
  }
  if (certifications.length) {
    out.push(
      chunk(
        'certification',
        'certifications',
        0,
        'Certifications',
        certifications.map((c) => `${c.name} — ${c.issuer}, ${c.issuedAt}`).join('\n'),
        { anchor: 'education' },
      ),
    );
  }

  // --- faq: the question AND each variant, all pointing at one answer -----
  for (const f of faq) {
    out.push(chunk('faq', f.id, 0, `Q: ${f.question}`, f.answer, { curatedAnswer: f.answer }));
    f.variants?.forEach((v, i) => {
      out.push(chunk('faq', f.id, i + 1, `Q: ${v}`, f.answer, { curatedAnswer: f.answer }));
    });
  }

  return out;
}

export const mockChunks = build();
