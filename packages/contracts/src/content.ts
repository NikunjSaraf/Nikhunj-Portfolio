/**
 * Types for `data/resume.json`.
 *
 * Hand-written rather than generated from the JSON Schema: the schema is the
 * authority at runtime and in CI, and this is the compile-time view of the same
 * contract. They are checked against each other by the web app failing to build
 * when a field is renamed in one and not the other.
 */

export type Availability = 'open-to-work' | 'open-to-offers' | 'not-looking';
export type SkillLevel = 'expert' | 'advanced' | 'proficient' | 'familiar';
export type SkillCategory =
  | 'language'
  | 'framework'
  | 'ai-ml'
  | 'database'
  | 'infrastructure'
  | 'tooling'
  | 'practice'
  | 'soft-skill';
export type ProjectStatus = 'active' | 'shipped' | 'archived' | 'prototype';
export type LinkKind =
  | 'repo'
  | 'live'
  | 'docs'
  | 'article'
  | 'paper'
  | 'video'
  | 'social'
  | 'other';

export interface ResumeLink {
  label: string;
  url: string;
  kind?: LinkKind;
}

export interface Profile {
  name: string;
  headline: string;
  summary: string;
  story?: string;
  location?: string;
  availability?: Availability;
  yearsOfExperience?: number;
  languages?: Array<{
    name: string;
    proficiency: 'native' | 'fluent' | 'professional' | 'conversational' | 'basic';
  }>;
  links?: ResumeLink[];
  /**
   * RAG-EXCLUDED. The web app may render these; the chat pipeline never sees
   * them. In the committed `resume.json` this deliberately holds no email or
   * phone at all — see the commit that filled the file.
   */
  contact?: {
    email?: string;
    phone?: string;
    preferredChannel?: 'email' | 'linkedin' | 'form';
  };
}

export interface ExperienceItem {
  id: string;
  company: string;
  role: string;
  employmentType?: 'full-time' | 'part-time' | 'contract' | 'internship' | 'freelance';
  location?: string;
  workMode?: 'onsite' | 'hybrid' | 'remote';
  startDate: string;
  endDate: string | null;
  summary: string;
  story?: string;
  highlights?: string[];
  skills?: string[];
  links?: ResumeLink[];
}

export interface ProjectItem {
  id: string;
  name: string;
  tagline: string;
  summary: string;
  story?: string;
  role?: string;
  startDate?: string;
  endDate?: string | null;
  status?: ProjectStatus;
  featured?: boolean;
  highlights?: string[];
  skills?: string[];
  links?: ResumeLink[];
  media?: Array<{ src: string; alt: string; kind?: 'image' | 'video' }>;
}

export interface SkillItem {
  id: string;
  name: string;
  category: SkillCategory;
  level?: SkillLevel;
  yearsOfExperience?: number;
  context?: string;
  featured?: boolean;
}

export interface EducationItem {
  id: string;
  institution: string;
  degree: string;
  field?: string;
  location?: string;
  startDate: string;
  endDate?: string | null;
  grade?: string;
  highlights?: string[];
}

export interface PublicationItem {
  id: string;
  title: string;
  type?: 'journal' | 'conference' | 'preprint' | 'patent' | 'article' | 'thesis';
  venue?: string;
  date: string;
  authors?: string[];
  abstract?: string;
  doi?: string;
  citations?: number;
  links?: ResumeLink[];
}

export interface AwardItem {
  id: string;
  title: string;
  issuer?: string;
  date: string;
  description?: string;
  links?: ResumeLink[];
}

export interface CertificationItem {
  id: string;
  name: string;
  issuer: string;
  issuedAt: string;
  expiresAt?: string | null;
  credentialId?: string;
  links?: ResumeLink[];
}

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
  variants?: string[];
  tags?: string[];
}

export interface Resume {
  version: number;
  updatedAt: string;
  profile: Profile;
  experience?: ExperienceItem[];
  projects?: ProjectItem[];
  skills?: SkillItem[];
  education?: EducationItem[];
  publications?: PublicationItem[];
  awards?: AwardItem[];
  certifications?: CertificationItem[];
  faq?: FaqItem[];
}

/** Display order and labels for skill categories. */
export const SKILL_CATEGORY_LABELS: Record<SkillCategory, string> = {
  language: 'Languages',
  framework: 'Frameworks',
  database: 'Databases',
  infrastructure: 'Cloud & Infrastructure',
  'ai-ml': 'AI & Machine Learning',
  tooling: 'Tooling',
  practice: 'Practices',
  'soft-skill': 'Ways of working',
};
