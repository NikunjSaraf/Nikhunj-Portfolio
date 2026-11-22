import { profile, resume } from '@/lib/resume';

export function Footer({ onOpenChat }: { onOpenChat: () => void }) {
  return (
    <footer className="footer">
      <div className="container footer-inner">
        <div className="footer-cta card">
          <h3>Still have a question?</h3>
          <p>
            The assistant answers from this resume and nothing else. It will tell you when it does
            not know something.
          </p>
          <button className="btn btn-primary" onClick={onOpenChat}>
            Ask it <span className="btn-arrow">→</span>
          </button>
        </div>

        <div className="footer-bottom">
          <span className="mono footer-meta">
            Content v{resume.version} · updated {resume.updatedAt}
          </span>
          <div className="footer-links">
            {profile.links?.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">
                {l.label}
              </a>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
