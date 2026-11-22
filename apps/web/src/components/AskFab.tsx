import { motion } from 'framer-motion';

/**
 * The floating way in.
 *
 * Pinned to the right edge and vertically centred rather than tucked in a
 * corner: the assistant is the point of this site, so its entry point should
 * sit in the reading path, not where a support widget would go. It drifts
 * gently so the eye catches it without it ever demanding attention.
 */
export function AskFab({ onClick }: { onClick: () => void }) {
  return (
    <motion.button
      className="askfab"
      onClick={onClick}
      aria-label="Ask the assistant"
      initial={{ opacity: 0, x: 24 }}
      animate={{ opacity: 1, x: 0, y: [0, -7, 0] }}
      transition={{
        opacity: { delay: 0.8, duration: 0.6 },
        x: { delay: 0.8, duration: 0.6, ease: [0.16, 1, 0.3, 1] },
        y: { duration: 5.5, repeat: Infinity, ease: 'easeInOut' },
      }}
    >
      <span className="askfab-ring" />
      <span className="askfab-mark">◈</span>
      <span className="askfab-label">Ask me anything</span>
      <kbd className="askfab-kbd mono">⌘K</kbd>
    </motion.button>
  );
}
