import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { SectionHead } from '@/components/SectionHead';
import { Reveal } from '@/components/Reveal';
import { duration, experience, formatRange, skillById } from '@/lib/resume';

export function Experience() {
  // The current role starts open: it is what most visitors came to read.
  const [open, setOpen] = useState<string | null>(experience[0]?.id ?? null);

  return (
    <section className="section" id="experience">
      <div className="container">
        <SectionHead index="02" title="Experience" />

        <div className="timeline">
          {experience.map((e, i) => {
            const isOpen = open === e.id;
            const isCurrent = e.endDate === null;
            return (
              <Reveal key={e.id} delay={i * 0.05}>
                <article
                  className={`exp card ${isOpen ? 'exp-open' : ''}`}
                  id={`experience-${e.id}`}
                >
                  <button
                    className="exp-head"
                    onClick={() => setOpen(isOpen ? null : e.id)}
                    aria-expanded={isOpen}
                  >
                    <span className={`exp-dot ${isCurrent ? 'exp-dot-live' : ''}`} />
                    <span className="exp-head-text">
                      <span className="exp-role">{e.role}</span>
                      <span className="exp-company">{e.company}</span>
                    </span>
                    <span className="exp-meta">
                      <span className="exp-range mono">{formatRange(e.startDate, e.endDate)}</span>
                      <span className="exp-duration mono">{duration(e.startDate, e.endDate)}</span>
                    </span>
                    <span className={`exp-chevron ${isOpen ? 'exp-chevron-open' : ''}`}>↓</span>
                  </button>

                  <AnimatePresence initial={false}>
                    {isOpen && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                        style={{ overflow: 'hidden' }}
                      >
                        <div className="exp-body">
                          <p className="exp-summary">{e.summary}</p>

                          {e.highlights && e.highlights.length > 0 && (
                            <ul className="exp-highlights">
                              {e.highlights.map((h, j) => (
                                <li key={j}>
                                  <span className="exp-bullet">▸</span>
                                  {h}
                                </li>
                              ))}
                            </ul>
                          )}

                          {e.skills && e.skills.length > 0 && (
                            <div className="exp-skills">
                              {e.skills.map((id) => (
                                <span key={id} className="tag">
                                  {skillById.get(id)?.name ?? id}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </article>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
