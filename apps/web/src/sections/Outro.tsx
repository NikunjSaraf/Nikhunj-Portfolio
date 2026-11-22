import { profile } from '@/lib/resume';
import { rails } from '@/lib/catalog';

/**
 * The footer.
 *
 * Carries real navigation rather than a copyright line: by the time someone
 * reaches the bottom they have scrolled past everything, and giving them a
 * way back up beats making them scroll it all again.
 */
type OutroLink =
  | { label: string; href: string; external?: boolean }
  | { label: string; ask: string };

export function Outro({ onAsk }: { onAsk: (q: string) => void }) {
  const year = new Date().getFullYear();

  const columns: Array<{ title: string; links: OutroLink[] }> = [
    {
      title: 'Explore',
      links: rails.map((r) => ({
        label: r.title
          .replace('Where he has worked', 'Experience')
          .replace('Things he has built', 'Projects')
          .replace('What he works with', 'Skills'),
        href: `#${r.id}`,
      })),
    },
    {
      title: 'Ask about',
      links: [
        { label: 'His background', ask: 'What kind of engineer is he?' },
        { label: 'Fintech work', ask: 'What fintech experience does he have?' },
        { label: 'AI experience', ask: 'What is his experience with AI?' },
        { label: 'How this site works', ask: 'How does this chatbot work?' },
      ],
    },
    {
      title: 'Elsewhere',
      links: [
        ...(profile.links ?? []).map((l) => ({ label: l.label, href: l.url, external: true })),
        { label: 'Get in touch', href: '#contact' },
      ],
    },
  ];

  return (
    <footer className="outro" id="outro">
      <div className="outro-inner">
        <div className="outro-grid">
          <div className="outro-brand">
            <a href="#hero" className="outro-mark">
              ◈
            </a>
            <p className="outro-name">{profile.name}</p>
            <p className="outro-where">{profile.location}</p>
            <button className="outro-ask" onClick={() => onAsk('')}>
              <span className="outro-ask-mark">◈</span>
              Ask anything
            </button>
          </div>

          {columns.map((col) => (
            <nav key={col.title} className="outro-col" aria-label={col.title}>
              <h3 className="outro-col-title mono">{col.title}</h3>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    {'ask' in l ? (
                      <button className="outro-link" onClick={() => onAsk(l.ask)}>
                        {l.label}
                      </button>
                    ) : (
                      <a
                        className="outro-link"
                        href={l.href}
                        {...(l.external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
                      >
                        {l.label}
                        {l.external && <span className="outro-ext">↗</span>}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className="outro-base">
          <span className="outro-copy mono">
            © {year} {profile.name}
          </span>
          <a className="outro-top mono" href="#hero">
            back to top ↑
          </a>
        </div>
      </div>
    </footer>
  );
}
