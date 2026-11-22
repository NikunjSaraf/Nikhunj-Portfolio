import { motion } from 'framer-motion';
import { profile } from '@/lib/resume';

/**
 * The one piece of long-form prose on the page.
 *
 * It was a slab of bright white text sitting on top of the particle field,
 * uniform from the first word to the last, and it read as pasted on rather
 * than part of the page. Three things fix that and all of them are hierarchy
 * rather than colour:
 *
 *   - the opening sentence is pulled out and set large; it is the best line
 *     he has and it was buried mid-paragraph
 *   - the rest of that paragraph steps down a size and a shade
 *   - the second paragraph steps down again
 *
 * So the eye lands, then settles, instead of meeting a uniform wall.
 */
export function Intro({ onAsk }: { onAsk: (q: string) => void }) {
  const story = profile.story ?? profile.summary;
  const [first = '', second = ''] = story.split('\n\n');

  // Split on the first sentence end that is followed by a capital, so an
  // abbreviation or a decimal cannot cut the line in the wrong place.
  const match = /^(.+?[.!?])\s+(?=[A-Z])/.exec(first);
  const opener = match ? match[1]! : first;
  const rest = match ? first.slice(match[0].length) : '';

  return (
    <section className="intro" id="intro">
      <motion.div
        className="intro-inner"
        initial={{ opacity: 0, y: 24 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.25 }}
        transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
      >
        <span className="intro-rule" aria-hidden="true" />

        <p className="intro-opener">{opener}</p>
        {rest && <p className="intro-body">{rest}</p>}
        {second && <p className="intro-tail">{second}</p>}

        <button
          className="intro-more"
          onClick={() => onAsk('Tell me more about his background and how he works')}
        >
          <span className="intro-more-mark">◈</span>
          There is more — ask about it
          <span className="intro-more-arrow">→</span>
        </button>
      </motion.div>
    </section>
  );
}
