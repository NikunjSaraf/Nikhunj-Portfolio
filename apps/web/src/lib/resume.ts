import type { Resume, SkillCategory, SkillItem } from '@portfolio/contracts';
// The single source of truth, imported directly at build time. The web app
// renders from the same file the RAG pipeline ingests, so the page and the
// chatbot can never disagree about a fact.
import raw from '../../../../data/resume.json';

export const resume = raw as unknown as Resume;

export const profile = resume.profile;
export const experience = resume.experience ?? [];
export const projects = resume.projects ?? [];
export const skills = resume.skills ?? [];
export const education = resume.education ?? [];
export const publications = resume.publications ?? [];
export const awards = resume.awards ?? [];
export const certifications = resume.certifications ?? [];
export const faq = resume.faq ?? [];

export const skillById = new Map(skills.map((s) => [s.id, s]));

/** Skills grouped by category, in the display order the contract defines. */
export function skillsByCategory(): Array<[SkillCategory, SkillItem[]]> {
  const groups = new Map<SkillCategory, SkillItem[]>();
  for (const s of skills) {
    const list = groups.get(s.category) ?? [];
    list.push(s);
    groups.set(s.category, list);
  }
  const order: SkillCategory[] = [
    'language',
    'framework',
    'database',
    'infrastructure',
    'ai-ml',
    'tooling',
    'practice',
    'soft-skill',
  ];
  return order.filter((c) => groups.has(c)).map((c) => [c, groups.get(c)!]);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2025-10" -> "Oct 2025". `null` is the current role, never a sentinel date. */
export function formatMonth(value: string | null | undefined): string {
  if (!value) return 'Present';
  const [y, m] = value.split('-');
  const idx = Number(m) - 1;
  return `${MONTHS[idx] ?? m} ${y}`;
}

export function formatRange(start?: string, end?: string | null): string {
  if (!start) return '';
  return `${formatMonth(start)} — ${formatMonth(end)}`;
}

/** Whole months between two YYYY-MM values, rendered as "2 yr 3 mo". */
export function duration(start: string, end: string | null | undefined): string {
  const [sy, sm] = start.split('-').map(Number);
  const now = new Date();
  const [ey, em] = end ? end.split('-').map(Number) : [now.getFullYear(), now.getMonth() + 1];
  const months = (ey! - sy!) * 12 + (em! - sm!) + 1;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (years === 0) return `${rest} mo`;
  if (rest === 0) return `${years} yr`;
  return `${years} yr ${rest} mo`;
}

export const AVAILABILITY_LABEL: Record<string, string> = {
  'open-to-work': 'Open to work',
  'open-to-offers': 'Open to offers',
  'not-looking': 'Not looking',
};
