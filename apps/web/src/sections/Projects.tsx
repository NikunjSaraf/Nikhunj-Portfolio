import { SectionHead } from '@/components/SectionHead';
import { Reveal } from '@/components/Reveal';
import { formatRange, projects, skillById } from '@/lib/resume';

const STATUS_LABEL: Record<string, string> = {
  active: 'In progress',
  shipped: 'Shipped',
  archived: 'Archived',
  prototype: 'Prototype',
};

export function Projects() {
  return (
    <section className="section" id="projects">
      <div className="container">
        <SectionHead index="03" title="Projects" />

        <div className="projects">
          {projects.map((p, i) => (
            <Reveal key={p.id} delay={i * 0.06}>
              <article
                className={`project card ${p.featured ? 'project-featured' : ''}`}
                id={`project-${p.id}`}
              >
                <div className="project-top">
                  <div>
                    <h3 className="project-name">{p.name}</h3>
                    <p className="project-tagline">{p.tagline}</p>
                  </div>
                  {p.status && (
                    <span className={`project-status project-status-${p.status}`}>
                      {STATUS_LABEL[p.status] ?? p.status}
                    </span>
                  )}
                </div>

                <p className="project-summary">{p.summary}</p>

                {p.highlights && p.highlights.length > 0 && (
                  <ul className="project-highlights">
                    {p.highlights.slice(0, 4).map((h, j) => (
                      <li key={j}>
                        <span className="exp-bullet">▸</span>
                        {h}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="project-foot">
                  {p.skills && (
                    <div className="project-skills">
                      {p.skills.slice(0, 7).map((id) => (
                        <span key={id} className="tag">
                          {skillById.get(id)?.name ?? id}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="project-meta mono">
                    {p.role && <span>{p.role}</span>}
                    {p.startDate && <span>{formatRange(p.startDate, p.endDate)}</span>}
                  </div>
                </div>

                {p.links && p.links.length > 0 && (
                  <div className="project-links">
                    {p.links.map((l) => (
                      <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">
                        {l.label} ↗
                      </a>
                    ))}
                  </div>
                )}
              </article>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
