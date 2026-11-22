import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Card } from '@/lib/catalog';

/**
 * Full-bleed detail view for one card.
 *
 * Deliberately not a small modal: a visitor who clicked a poster wants to read,
 * and a cramped dialog with its own scrollbar fights that. The page behind is
 * locked so the two do not scroll against each other.
 */
export function Detail({
  card,
  onClose,
  onAsk,
}: {
  card: Card | null;
  onClose: () => void;
  onAsk: (question: string) => void;
}) {
  useEffect(() => {
    if (!card) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [card, onClose]);

  return (
    <AnimatePresence>
      {card && (
        <motion.div
          className="detail"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25 }}
        >
          <button className="detail-backdrop" onClick={onClose} aria-label="Close" />

          <motion.div
            className={`detail-panel detail-${card.accent}`}
            initial={{ y: 40, opacity: 0, scale: 0.985 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 24, opacity: 0, scale: 0.99 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          >
            <button className="detail-close" onClick={onClose} aria-label="Close">
              ✕
            </button>

            <header className="detail-head">
              <span className="detail-kicker mono">
                {card.live && <span className="poster-live" />}
                {card.kicker}
              </span>
              <h2 className="detail-title">{card.title}</h2>
              {card.subtitle && <p className="detail-sub">{card.subtitle}</p>}
            </header>

            <div className="detail-body">
              {card.detail.map((block, i) => (
                <section key={i} className="detail-block">
                  <h3 className="detail-block-title">{block.heading}</h3>
                  {block.body && block.body.split('\n\n').map((p, j) => <p key={j}>{p}</p>)}
                  {block.bullets && (
                    <ul className="detail-list">
                      {block.bullets.map((b, j) => (
                        <li key={j}>
                          <span className="detail-dash" />
                          {b}
                        </li>
                      ))}
                    </ul>
                  )}
                  {block.tags && (
                    <div className="detail-tags">
                      {block.tags.map((t) => (
                        <span key={t} className="chip">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              ))}

              {card.links && card.links.length > 0 && (
                <div className="detail-links">
                  {card.links.map((l) => (
                    <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">
                      {l.label} ↗
                    </a>
                  ))}
                </div>
              )}
            </div>

            <footer className="detail-foot">
              <span className="detail-foot-label mono">ask the assistant</span>
              <div className="detail-prompts">
                {card.prompts.map((p) => (
                  <button
                    key={p}
                    className="detail-prompt"
                    onClick={() => {
                      onClose();
                      onAsk(p);
                    }}
                  >
                    {p}
                    <span className="detail-prompt-arrow">→</span>
                  </button>
                ))}
              </div>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
