import { motion } from 'framer-motion';
import { LENSES, type LensId } from '@/lib/lens';
import { profile } from '@/lib/resume';

/**
 * "Who's asking?"
 *
 * The second gate. It looks like a profile picker, and it would be pure
 * theatre if it only changed a colour — so it does two real things: it
 * reorders the rails, and it changes what the assistant offers to answer.
 * Both are visible within one screen of choosing.
 */
export function LensSelect({ onPick }: { onPick: (id: LensId) => void }) {
  return (
    <motion.div
      className="lens"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.04, filter: 'blur(10px)' }}
      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="lens-inner">
        <motion.p
          className="lens-kicker mono"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15, duration: 0.5 }}
        >
          {profile.name} — portfolio
        </motion.p>

        <motion.h2
          className="lens-title"
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.25, duration: 0.6 }}
        >
          Who&rsquo;s asking?
        </motion.h2>

        <motion.p
          className="lens-sub"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.4, duration: 0.5 }}
        >
          It changes the order things appear in, and what the assistant offers to answer. You can
          switch at any time.
        </motion.p>

        <div className="lens-grid">
          {LENSES.map((l, i) => (
            <motion.button
              key={l.id}
              className={`lens-card lens-card-${l.id}`}
              onClick={() => onPick(l.id)}
              initial={{ opacity: 0, y: 22 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                delay: 0.5 + i * 0.09,
                duration: 0.6,
                ease: [0.16, 1, 0.3, 1],
              }}
            >
              <span className="lens-card-glow" />
              <span className="lens-mark">{l.mark}</span>
              <span className="lens-label">{l.label}</span>
              <span className="lens-tagline">{l.tagline}</span>
              <span className="lens-enter mono">enter →</span>
            </motion.button>
          ))}
        </div>

        <motion.button
          className="lens-skip mono"
          onClick={() => onPick('curious')}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.9, duration: 0.5 }}
        >
          just show me everything
        </motion.button>
      </div>
    </motion.div>
  );
}
