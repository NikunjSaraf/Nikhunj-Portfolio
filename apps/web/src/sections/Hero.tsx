import { motion } from 'framer-motion';
import { AVAILABILITY_LABEL, profile } from '@/lib/resume';

export function Hero({ onOpenChat }: { onOpenChat: () => void }) {
  const [first, ...rest] = profile.name.split(' ');

  return (
    <section className="hero" id="top">
      <div className="container hero-inner">
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
        >
          {profile.availability && (
            <div className="hero-status">
              <span className="hero-status-pulse" />
              {AVAILABILITY_LABEL[profile.availability]}
              {profile.location && <span className="hero-status-sep">·</span>}
              {profile.location}
            </div>
          )}

          <h1 className="hero-name">
            {first}
            <span className="hero-name-rest"> {rest.join(' ')}</span>
          </h1>

          <p className="hero-headline">{profile.headline}</p>
          <p className="hero-summary">{profile.summary}</p>

          <div className="hero-actions">
            <button className="btn btn-primary" onClick={onOpenChat}>
              Ask the assistant
              <span className="btn-arrow">→</span>
            </button>
            <a className="btn btn-ghost" href="#experience">
              See my work
            </a>
          </div>

          {profile.links && profile.links.length > 0 && (
            <div className="hero-links">
              {profile.links.map((l) => (
                <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">
                  {l.label}
                  <span className="hero-link-arrow">↗</span>
                </a>
              ))}
            </div>
          )}
        </motion.div>
      </div>

      <motion.div
        className="hero-scroll"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 1.2, duration: 0.8 }}
      >
        <span className="hero-scroll-line" />
        <span className="hero-scroll-label">scroll</span>
      </motion.div>
    </section>
  );
}
