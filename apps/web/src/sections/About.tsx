import { SectionHead } from '@/components/SectionHead';
import { Reveal } from '@/components/Reveal';
import { experience, profile, projects, skills } from '@/lib/resume';

export function About() {
  const paragraphs = (profile.story ?? profile.summary).split('\n\n');

  const stats = [
    {
      value: `${profile.yearsOfExperience ?? experience.length}+`,
      label: 'Years building software',
    },
    { value: String(experience.length), label: 'Companies' },
    { value: String(projects.length), label: 'Projects shipped' },
    { value: String(skills.length), label: 'Technologies' },
  ];

  return (
    <section className="section" id="about">
      <div className="container">
        <SectionHead index="01" title="About" />
        <div className="about-grid">
          <Reveal className="about-prose">
            {paragraphs.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </Reveal>

          <Reveal delay={0.1} className="about-side">
            <div className="stats">
              {stats.map((s) => (
                <div key={s.label} className="stat">
                  <span className="stat-value">{s.value}</span>
                  <span className="stat-label">{s.label}</span>
                </div>
              ))}
            </div>

            {profile.languages && profile.languages.length > 0 && (
              <div className="about-languages card">
                <h3 className="about-languages-title">Languages</h3>
                <ul>
                  {profile.languages.map((l) => (
                    <li key={l.name}>
                      <span>{l.name}</span>
                      <span className="mono about-lang-level">{l.proficiency}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Reveal>
        </div>
      </div>
    </section>
  );
}
