import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CHAT_LIMITS, type AnswerTier, type Citation } from '@portfolio/contracts';
import { IS_MOCK, newSessionId, sendMessage } from '@/lib/chatClient';
import { SUGGESTED_QUESTIONS, warmRetrieval } from '@/lib/mockChat';
import { lensById, type LensId } from '@/lib/lens';
import { cardById } from '@/lib/catalog';
import { profile } from '@/lib/resume';
import type { Card } from '@/lib/catalog';

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tier?: AnswerTier;
  citations?: Citation[];
  streaming?: boolean;
  latencyMs?: number;
}

const TIER_META: Record<AnswerTier, { label: string; hint: string }> = {
  llm: { label: 'answered', hint: 'Written from the sources below' },
  retrieval: {
    label: 'from resume',
    hint: 'The language model was unavailable, so these are the matching passages',
  },
  curated: { label: 'in his words', hint: 'A pre-written answer from his FAQ' },
  refusal: { label: 'declined', hint: 'Outside what the assistant knows' },
};

export function Spotlight({
  open,
  seed,
  lens,
  onClose,
  onOpenCard,
}: {
  open: boolean;
  /** A question to ask immediately on open, from a card's "ask about this". */
  seed: string | null;
  lens: LensId | null;
  onClose: () => void;
  onOpenCard: (card: Card) => void;
}) {
  // Lens questions first, then the standing set — including the PII probe,
  // which stays on offer in every lens because it is the best demonstration
  // the site has.
  const suggestions = [
    ...((lens ? lensById.get(lens)?.questions : null) ?? []),
    ...SUGGESTED_QUESTIONS.slice(-1),
  ].slice(0, 5);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const sessionId = useRef(newSessionId());
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const seedRef = useRef<string | null>(null);

  const ask = useCallback(
    (question: string) => {
      const q = question.trim();
      if (!q || busy) return;

      const replyId = crypto.randomUUID();
      setTurns((t) => [
        ...t,
        { id: crypto.randomUUID(), role: 'user', text: q },
        { id: replyId, role: 'assistant', text: '', streaming: true },
      ]);
      setInput('');
      setBusy(true);

      const patch = (fn: (t: Turn) => Turn) =>
        setTurns((all) => all.map((t) => (t.id === replyId ? fn(t) : t)));

      abortRef.current = sendMessage(q, sessionId.current, {
        onSources: ({ tier, citations }) => patch((t) => ({ ...t, tier, citations })),
        onToken: (text) => patch((t) => ({ ...t, text: t.text + text })),
        onDone: (r) => {
          patch((t) => ({
            ...t,
            text: r.answer,
            tier: r.tier,
            citations: r.citations,
            latencyMs: r.latencyMs,
            streaming: false,
          }));
          setBusy(false);
        },
        onError: (message) => {
          patch((t) => ({ ...t, text: message, tier: 'refusal', streaming: false }));
          setBusy(false);
        },
      });
    },
    [busy],
  );

  // Fire a seeded question once per open, never twice for the same seed.
  useEffect(() => {
    if (open && seed && seedRef.current !== seed) {
      seedRef.current = seed;
      ask(seed);
    }
    if (!open) seedRef.current = null;
  }, [open, seed, ask]);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [turns]);

  // Start fetching the embedding model the moment the panel opens, not when
  // the first question is submitted. A visitor takes a few seconds to read
  // the suggestions and type, and that is the budget we have. If it is not
  // ready in time, BM25 answers instead — nothing waits on this.
  useEffect(() => {
    if (open && IS_MOCK) void warmRetrieval();
  }, [open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 80);
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => () => abortRef.current?.(), []);

  const over = input.length > CHAT_LIMITS.maxMessageChars;
  const empty = turns.length === 0;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="spot"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <button className="spot-backdrop" onClick={onClose} aria-label="Close" />

          <motion.div
            className="spot-panel"
            role="dialog"
            aria-label="Ask about Nikhunj"
            initial={{ y: -16, opacity: 0, scale: 0.97 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: -10, opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className={`spot-input-row ${over ? 'spot-over' : ''}`}>
              <span className="spot-mark">◈</span>
              <textarea
                ref={inputRef}
                className="spot-input"
                rows={1}
                value={input}
                placeholder={`Ask anything about ${profile.name.split(' ')[0]}…`}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!over) ask(input);
                  }
                }}
              />
              {busy ? (
                <span className="spot-spin" />
              ) : (
                <button
                  className="spot-send"
                  onClick={() => !over && ask(input)}
                  disabled={!input.trim() || over}
                  aria-label="Send"
                >
                  ↵
                </button>
              )}
              <button className="spot-esc mono" onClick={onClose}>
                esc
              </button>
            </div>

            <div className="spot-scroll" ref={scrollRef}>
              {empty && (
                <div className="spot-empty">
                  <span className="spot-empty-label mono">try asking</span>
                  <div className="spot-chips">
                    {suggestions.map((q) => (
                      <button key={q} className="spot-chip" onClick={() => ask(q)}>
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {turns.map((t) =>
                t.role === 'user' ? (
                  <div key={t.id} className="spot-q">
                    <span className="spot-q-mark mono">you</span>
                    {t.text}
                  </div>
                ) : (
                  <div key={t.id} className="spot-a">
                    {t.tier && (
                      <span className={`tier tier-${t.tier}`} title={TIER_META[t.tier].hint}>
                        <span className="tier-dot" />
                        {TIER_META[t.tier].label}
                        {t.latencyMs !== undefined && (
                          <span className="tier-ms mono">{t.latencyMs}ms</span>
                        )}
                      </span>
                    )}

                    {t.text === '' && t.streaming ? (
                      <div className="spot-thinking">
                        <span />
                        <span />
                        <span />
                        <em>searching his resume</em>
                      </div>
                    ) : (
                      <div className="spot-text">
                        {t.text.split('\n\n').map((p, i) => (
                          <p key={i}>{p}</p>
                        ))}
                        {t.streaming && <span className="caret" />}
                      </div>
                    )}

                    {!t.streaming && t.citations && t.citations.length > 0 && (
                      <SourceCards citations={t.citations} onOpenCard={onOpenCard} />
                    )}
                  </div>
                ),
              )}
            </div>

            <footer className="spot-foot">
              {IS_MOCK ? (
                <span className="spot-preview mono">
                  <span className="spot-preview-tag">preview</span>
                  keyword search in your browser, not the real pipeline
                </span>
              ) : (
                <span className={over ? 'spot-count spot-count-over' : 'spot-count'}>
                  {input.length}/{CHAT_LIMITS.maxMessageChars}
                </span>
              )}
              <span className="spot-hint mono">contact details are excluded by design</span>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * Citations rendered as openable cards rather than a list of filenames.
 *
 * A source the visitor can click into is evidence; a chunk id is a debug
 * artefact. Each one maps back to the same poster they could have browsed to,
 * which closes the loop between asking and reading.
 */
function SourceCards({
  citations,
  onOpenCard,
}: {
  citations: Citation[];
  onOpenCard: (card: Card) => void;
}) {
  const resolved = citations
    .map((c) => ({ citation: c, card: cardById.get(`${c.section}.${c.sourceId}`) }))
    .filter((r, i, all) => all.findIndex((x) => x.card?.ref === r.card?.ref) === i);

  return (
    <div className="spot-sources">
      <span className="spot-sources-label mono">sources</span>
      <div className="spot-source-row">
        {resolved.map(({ citation, card }) =>
          card ? (
            <button
              key={citation.chunkId}
              className={`spot-source spot-source-${card.accent}`}
              onClick={() => onOpenCard(card)}
            >
              <span className="spot-source-section mono">{card.section}</span>
              <span className="spot-source-title">{card.title}</span>
              <span className="spot-source-open mono">open ↗</span>
            </button>
          ) : (
            <span key={citation.chunkId} className="spot-source spot-source-flat">
              <span className="spot-source-section mono">{citation.section}</span>
              <span className="spot-source-title">{citation.title}</span>
            </span>
          ),
        )}
      </div>
    </div>
  );
}
