import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Tilt } from '@/components/Tilt';
import type { Card, Rail as RailModel } from '@/lib/catalog';

/**
 * A horizontally scrolling row of poster cards.
 *
 * Native scrolling with `scroll-snap` rather than a carousel library: it keeps
 * trackpad, touch and keyboard behaviour that people already expect, and the
 * arrows are an addition for mouse users rather than the only way through.
 */
export function Rail({
  rail,
  onOpen,
  onAsk,
  index,
}: {
  rail: RailModel;
  onOpen: (card: Card) => void;
  onAsk: (question: string) => void;
  index: number;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  const measure = () => {
    const el = track.current;
    if (!el) return;
    setEdges({
      start: el.scrollLeft < 8,
      end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8,
    });
  };

  useEffect(() => {
    measure();
    const el = track.current;
    if (!el) return;
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);

  const nudge = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.round(el.clientWidth * 0.8), behavior: 'smooth' });
  };

  return (
    <section className="rail" id={rail.id}>
      <header className="rail-head">
        <div className="rail-head-text">
          <h2 className="rail-title">
            <span className="rail-index mono">{String(index).padStart(2, '0')}</span>
            {rail.title}
          </h2>
          <p className="rail-caption">{rail.caption}</p>
        </div>
        <div className="rail-arrows">
          <button
            className="rail-arrow"
            onClick={() => nudge(-1)}
            disabled={edges.start}
            aria-label={`Scroll ${rail.title} left`}
          >
            ‹
          </button>
          <button
            className="rail-arrow"
            onClick={() => nudge(1)}
            disabled={edges.end}
            aria-label={`Scroll ${rail.title} right`}
          >
            ›
          </button>
        </div>
      </header>

      <div className={`rail-track-wrap ${edges.end ? '' : 'rail-fade-end'}`}>
        <div className="rail-track" ref={track}>
          {rail.cards.map((card, i) => (
            <Poster
              key={card.ref}
              card={card}
              delay={i * 0.04}
              onOpen={() => onOpen(card)}
              onAsk={() => onAsk(card.prompts[0]!)}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function Poster({
  card,
  delay,
  onOpen,
  onAsk,
}: {
  card: Card;
  delay: number;
  onOpen: () => void;
  onAsk: () => void;
}) {
  return (
    <motion.article
      className={`poster poster-${card.accent}`}
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: 0.5, delay, ease: [0.16, 1, 0.3, 1] }}
    >
      <Tilt className="poster-tilt">
        <button className="poster-face" onClick={onOpen}>
          <span className="poster-glow" />
          <span className="poster-sheen" />

          <span className="poster-top">
            <span className="poster-kicker mono">
              {card.live && <span className="poster-live" />}
              {card.kicker}
            </span>
            {card.meta && <span className="poster-meta mono">{card.meta}</span>}
          </span>

          <span className="poster-body">
            <span className="poster-title">{card.title}</span>
            {card.subtitle && <span className="poster-sub">{card.subtitle}</span>}
            <span className="poster-blurb">{card.blurb}</span>
          </span>

          {card.tags && card.tags.length > 0 && (
            <span className="poster-tags">
              {card.tags.slice(0, 4).map((t) => (
                <span key={t} className="chip">
                  {t}
                </span>
              ))}
              {card.tags.length > 4 && (
                <span className="chip chip-more">+{card.tags.length - 4}</span>
              )}
            </span>
          )}

          <span className="poster-open mono">open ↗</span>
        </button>
      </Tilt>

      {/* The hook. Every card is a question waiting to be asked, and the
          invitation sits on the card rather than in a corner of the screen. */}
      <button
        className="poster-ask"
        onClick={(e) => {
          e.stopPropagation();
          onAsk();
        }}
      >
        <span className="poster-ask-mark">◈</span>
        Ask about this
      </button>
    </motion.article>
  );
}
