import { motion } from 'framer-motion';
import { profile } from '@/lib/resume';

/**
 * The one piece of long-form prose on the page.
 *
 * Everything else is a card; this is deliberately not, because the opening of
 * his story is the strongest line he has and it would be wasted inside a
 * poster. Only the first two paragraphs — the rest is reachable by asking.
 */
export function Intro({ onAsk }: { onAsk: (q: string) => void }) {
  const paragraphs = (profile.story ?? profile.summary).split('\n\n');
  const [lead, ...rest] = paragraphs;

  return (
    <section className="intro" id="intro">
      <motion.div
        className="intro-inner"
        initial={{ opacity: 0, y: 24 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
      >
        <p className="intro-lead">{lead}</p>
        {rest[0] && <p className="intro-rest">{rest[0]}</p>}
        <button
          className="intro-more"
          onClick={() => onAsk('Tell me more about his background and how he works')}
        >
          There is more — ask about it
          <span className="intro-more-arrow">→</span>
        </button>
      </motion.div>
    </section>
  );
}
