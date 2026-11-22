import { SectionHead } from '@/components/SectionHead';
import { Reveal } from '@/components/Reveal';
import {
  awards,
  certifications,
  education,
  formatMonth,
  formatRange,
  publications,
} from '@/lib/resume';

export function Background() {
  return (
    <section className="section" id="education">
      <div className="container">
        <SectionHead index="05" title="Background" />

        <div className="bg-grid">
          <Reveal className="bg-col">
            <h3 className="bg-heading">Education</h3>
            {education.map((e) => (
              <div key={e.id} className="bg-item card">
                <div className="bg-item-head">
                  <span className="bg-item-title">
                    {e.degree} {e.field}
                  </span>
                  <span className="mono bg-item-date">{formatRange(e.startDate, e.endDate)}</span>
                </div>
                <p className="bg-item-sub">{e.institution}</p>
                {e.grade && <span className="tag tag-accent">{e.grade}</span>}
                {e.highlights && (
                  <ul className="bg-item-list">
                    {e.highlights.map((h, i) => (
                      <li key={i}>
                        <span className="exp-bullet">▸</span>
                        {h}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}

            {publications.length > 0 && (
              <>
                <h3 className="bg-heading">Publication</h3>
                {publications.map((p) => (
                  <div key={p.id} className="bg-item card">
                    <div className="bg-item-head">
                      <span className="bg-item-title">{p.title}</span>
                      <span className="mono bg-item-date">{formatMonth(p.date)}</span>
                    </div>
                    <p className="bg-item-sub">{p.venue}</p>
                    {p.abstract && <p className="bg-abstract">{p.abstract}</p>}
                  </div>
                ))}
              </>
            )}
          </Reveal>

          <Reveal delay={0.08} className="bg-col">
            <h3 className="bg-heading">Awards</h3>
            {awards.map((a) => (
              <div key={a.id} className="bg-item card">
                <div className="bg-item-head">
                  <span className="bg-item-title">{a.title}</span>
                  <span className="mono bg-item-date">{formatMonth(a.date)}</span>
                </div>
                {a.issuer && <p className="bg-item-sub">{a.issuer}</p>}
                {a.description && <p className="bg-abstract">{a.description}</p>}
              </div>
            ))}

            <h3 className="bg-heading">Certifications</h3>
            {certifications.map((c) => (
              <div key={c.id} className="bg-item card">
                <div className="bg-item-head">
                  <span className="bg-item-title">{c.name}</span>
                  <span className="mono bg-item-date">{formatMonth(c.issuedAt)}</span>
                </div>
                <p className="bg-item-sub">{c.issuer}</p>
              </div>
            ))}
          </Reveal>
        </div>
      </div>
    </section>
  );
}
