import { useState } from 'react';
import { SKILL_CATEGORY_LABELS } from '@portfolio/contracts';
import { SectionHead } from '@/components/SectionHead';
import { Reveal } from '@/components/Reveal';
import { skillsByCategory } from '@/lib/resume';

const LEVEL_WEIGHT: Record<string, number> = {
  expert: 4,
  advanced: 3,
  proficient: 2,
  familiar: 1,
};

export function Skills() {
  const groups = skillsByCategory();
  const [hovered, setHovered] = useState<string | null>(null);

  return (
    <section className="section" id="skills">
      <div className="container">
        <SectionHead index="04" title="Skills" />
        <p className="skills-note">
          Levels are self-assessed and deliberately conservative. Hover any skill to see where it
          was actually used — the context matters more than the label.
        </p>

        <div className="skills-grid">
          {groups.map(([cat, list], i) => (
            <Reveal key={cat} delay={i * 0.04} className="skill-group card">
              <h3 className="skill-group-title">
                {SKILL_CATEGORY_LABELS[cat]}
                <span className="skill-group-count mono">{list.length}</span>
              </h3>
              <ul className="skill-list">
                {list.map((s) => (
                  <li
                    key={s.id}
                    className={`skill ${hovered === s.id ? 'skill-hovered' : ''}`}
                    onMouseEnter={() => setHovered(s.id)}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <div className="skill-row">
                      <span className="skill-name">
                        {s.name}
                        {s.featured && <span className="skill-star">◆</span>}
                      </span>
                      {s.level && (
                        <span className="skill-level" title={s.level}>
                          {[1, 2, 3, 4].map((n) => (
                            <span
                              key={n}
                              className={`skill-pip ${
                                n <= (LEVEL_WEIGHT[s.level!] ?? 0) ? 'skill-pip-on' : ''
                              }`}
                            />
                          ))}
                        </span>
                      )}
                    </div>
                    {s.context && hovered === s.id && <p className="skill-context">{s.context}</p>}
                  </li>
                ))}
              </ul>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
