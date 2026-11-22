import { profile, resume } from '@/lib/resume';

export function Outro({ onAsk }: { onAsk: (q: string) => void }) {
  return (
    <footer className="outro" id="outro">
      <div className="outro-inner">
        <h2 className="outro-title">
          Still curious?
          <span className="outro-title-dim">Ask the assistant.</span>
        </h2>
        <p className="outro-copy">
          It answers from this resume and nothing else, tells you which tier the answer came from,
          and shows its sources. It will say when it does not know — and it genuinely does not know
          his phone number.
        </p>
        <button className="outro-btn" onClick={() => onAsk('')}>
          <span className="hero-ask-mark">◈</span>
          Ask anything
          <kbd className="hero-ask-kbd mono">⌘K</kbd>
        </button>

        <div className="outro-foot">
          <span className="mono outro-meta">
            content v{resume.version} · updated {resume.updatedAt}
          </span>
          <div className="outro-links">
            {profile.links?.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">
                {l.label} ↗
              </a>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
