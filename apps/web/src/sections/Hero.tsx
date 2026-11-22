import { motion } from 'framer-motion';
import { AVAILABILITY_LABEL, experience, profile, projects, skills } from '@/lib/resume';
import { lensById, type LensId } from '@/lib/lens';

const word = {
  hidden: { opacity: 0, y: '0.4em', filter: 'blur(8px)' },
  show: { opacity: 1, y: 0, filter: 'blur(0px)' },
};

export function Hero({ onAsk, lens }: { onAsk: (q: string) => void; lens: LensId | null }) {
  // The seeds under the input are the lens made visible. Picking "Hiring" and
  // seeing the same three generic questions would expose the choice as theatre.
  const seeds = (lens ? lensById.get(lens)?.questions : null)?.slice(0, 3) ?? [
    'What kind of engineer is he?',
    'What has he built?',
    'Why Germany?',
  ];
  const parts = profile.name.split(' ');
  const years = profile.yearsOfExperience ?? 6;

  const facts = [
    { v: `${years}+`, l: 'years' },
    { v: String(experience.length), l: 'companies' },
    { v: String(projects.length), l: 'projects' },
    { v: String(skills.length), l: 'technologies' },
  ];

  return (
    <section className="hero" id="hero">
      <div className="hero-inner">
        {profile.availability && (
          <motion.div
            className="hero-status"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.1, duration: 0.6 }}
          >
            <span className="hero-pulse" />
            <span className="mono">
              {AVAILABILITY_LABEL[profile.availability]} · {profile.location}
            </span>
          </motion.div>
        )}

        {/* Each word animates in separately — the name is the one piece of
            theatre on the page, so it gets the budget. */}
        <h1 className="hero-name">
          {parts.map((p, i) => (
            <motion.span
              key={p}
              className={i === parts.length - 1 ? 'hero-word hero-word-lit' : 'hero-word'}
              variants={word}
              initial="hidden"
              animate="show"
              transition={{
                delay: 0.15 + i * 0.12,
                duration: 0.9,
                ease: [0.16, 1, 0.3, 1],
              }}
            >
              {p}
            </motion.span>
          ))}
        </h1>

        <motion.p
          className="hero-line"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.5, duration: 0.7 }}
        >
          {profile.headline}
        </motion.p>

        <motion.div
          className="hero-cta"
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.65, duration: 0.7 }}
        >
          {/* The primary action on the page is to ASK, not to scroll. It is
              styled as an input so the affordance is unmistakable. */}
          <button className="hero-ask" onClick={() => onAsk('')}>
            <span className="hero-ask-mark">◈</span>
            <span className="hero-ask-text">
              Ask me anything about my work
              <span className="hero-ask-caret" />
            </span>
            <kbd className="hero-ask-kbd mono">⌘K</kbd>
          </button>

          <div className="hero-seeds">
            {seeds.map((q) => (
              <button key={q} className="hero-seed" onClick={() => onAsk(q)}>
                {q}
              </button>
            ))}
          </div>
        </motion.div>

        <motion.div
          className="hero-facts"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.9, duration: 0.8 }}
        >
          {facts.map((f) => (
            <div key={f.l} className="hero-fact">
              <span className="hero-fact-v">{f.v}</span>
              <span className="hero-fact-l mono">{f.l}</span>
            </div>
          ))}
        </motion.div>
      </div>

      <motion.a
        href="#work"
        className="hero-scroll"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 1.4, duration: 0.8 }}
      >
        <span className="hero-scroll-label mono">or browse</span>
        <span className="hero-scroll-line" />
      </motion.a>
    </section>
  );
}
