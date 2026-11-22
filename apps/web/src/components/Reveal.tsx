import { motion } from 'framer-motion';
import type { ReactNode } from 'react';

/**
 * Fade and lift on first scroll into view.
 *
 * `once` matters: re-animating every time a section scrolls back past is
 * distracting on a page people scroll up and down. `amount: 0.15` fires when a
 * sliver is visible, so tall sections do not wait until they are half on screen.
 */
export function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.15 }}
      transition={{ duration: 0.55, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}
