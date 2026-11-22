import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CHAT_LIMITS, type AnswerTier, type Citation } from '@portfolio/contracts';
import { IS_MOCK, newSessionId, sendMessage } from '@/lib/chatClient';
import { ASSISTANT_GREETING, SUGGESTED_QUESTIONS } from '@/lib/mockChat';
import { profile } from '@/lib/resume';

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tier?: AnswerTier;
  citations?: Citation[];
  streaming?: boolean;
  latencyMs?: number;
}

/**
 * Tier badges. The visitor is told which tier answered, every time.
 *
 * This is a deliberate product decision, not a debug affordance: an answer
 * assembled from retrieved passages reads differently from a written one, and
 * presenting both as the same thing would be misleading.
 */
const TIER_META: Record<AnswerTier, { label: string; hint: string }> = {
  llm: { label: 'answered', hint: 'Written from the passages below' },
  retrieval: {
    label: 'from resume',
    hint: 'The language model was unavailable, so these are the matching passages',
  },
  curated: { label: 'curated', hint: 'A pre-written answer in his own words' },
  refusal: { label: 'declined', hint: 'Outside what the assistant knows' },
};

function TierBadge({ tier, latencyMs }: { tier: AnswerTier; latencyMs?: number }) {
  const meta = TIER_META[tier];
  return (
    <span className={`tier tier-${tier}`} title={meta.hint}>
      <span className="tier-dot" />
      {meta.label}
      {latencyMs !== undefined && <span className="tier-ms mono">{latencyMs}ms</span>}
    </span>
  );
}

function Sources({ citations }: { citations: Citation[] }) {
  const [open, setOpen] = useState(false);
  if (citations.length === 0) return null;

  return (
    <div className="sources">
      <button className="sources-toggle" onClick={() => setOpen((o) => !o)}>
        <span className={`sources-chevron ${open ? 'sources-chevron-open' : ''}`}>▸</span>
        {citations.length} source{citations.length > 1 ? 's' : ''}
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.ul
            className="sources-list"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25 }}
            style={{ overflow: 'hidden' }}
          >
            {citations.map((c) => (
              <li key={c.chunkId} className="source">
                <div className="source-head">
                  <span className="source-section mono">{c.section}</span>
                  <span className="source-title">{c.title}</span>
                </div>
                {c.anchor && (
                  <a className="source-jump" href={`#${c.anchor}`}>
                    jump to it ↗
                  </a>
                )}
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Chat({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const sessionId = useRef(newSessionId());
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<(() => void) | null>(null);

  // Keep the newest turn in view as tokens arrive.
  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [turns]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const ask = useCallback(
    (question: string) => {
      const q = question.trim();
      if (!q || busy) return;

      const userTurn: Turn = { id: crypto.randomUUID(), role: 'user', text: q };
      const replyId = crypto.randomUUID();
      setTurns((t) => [
        ...t,
        userTurn,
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
          patch((t) => ({
            ...t,
            text: message,
            tier: 'refusal',
            streaming: false,
          }));
          setBusy(false);
        },
      });
    },
    [busy],
  );

  useEffect(() => () => abortRef.current?.(), []);

  const over = input.length > CHAT_LIMITS.maxMessageChars;

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            className="chat-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {open && (
          <motion.aside
            className="chat"
            role="dialog"
            aria-label="Ask about Nikhunj"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 32, stiffness: 300 }}
          >
            <header className="chat-head">
              <div>
                <h2 className="chat-title">
                  <span className="chat-title-mark">◈</span>
                  Ask about {profile.name.split(' ')[0]}
                </h2>
                <p className="chat-sub">Grounded in his resume. Nothing else.</p>
              </div>
              <button className="chat-close" onClick={onClose} aria-label="Close">
                ✕
              </button>
            </header>

            {IS_MOCK && (
              <div className="chat-mock-banner">
                <strong>Preview mode.</strong> Answers come from a simple keyword search in your
                browser, not the real retrieval pipeline. Tiers, citations and refusals behave as
                they will in production.
              </div>
            )}

            <div className="chat-scroll" ref={scrollRef}>
              <div className="chat-greeting">
                <p>{ASSISTANT_GREETING}</p>
              </div>

              {turns.length === 0 && (
                <div className="chat-suggestions">
                  <span className="chat-suggestions-label mono">try asking</span>
                  {SUGGESTED_QUESTIONS.map((q) => (
                    <button key={q} className="chat-chip" onClick={() => ask(q)}>
                      {q}
                    </button>
                  ))}
                </div>
              )}

              {turns.map((t) =>
                t.role === 'user' ? (
                  <div key={t.id} className="bubble bubble-user">
                    {t.text}
                  </div>
                ) : (
                  <div key={t.id} className="bubble bubble-assistant">
                    {t.tier && <TierBadge tier={t.tier} latencyMs={t.latencyMs} />}
                    {t.text === '' && t.streaming ? (
                      <div className="thinking">
                        <span />
                        <span />
                        <span />
                        <em>searching his resume</em>
                      </div>
                    ) : (
                      <div className="bubble-text">
                        {t.text.split('\n\n').map((p, i) => (
                          <p key={i}>{p}</p>
                        ))}
                        {t.streaming && <span className="caret" />}
                      </div>
                    )}
                    {!t.streaming && t.citations && <Sources citations={t.citations} />}
                  </div>
                ),
              )}
            </div>

            <form
              className="chat-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!over) ask(input);
              }}
            >
              <div className={`chat-input-wrap ${over ? 'chat-input-over' : ''}`}>
                <textarea
                  ref={inputRef}
                  className="chat-input"
                  value={input}
                  rows={1}
                  placeholder="Ask about his experience, projects or skills…"
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    // Enter sends; Shift+Enter is a newline. Standard for chat.
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (!over) ask(input);
                    }
                  }}
                />
                <button
                  className="chat-send"
                  type="submit"
                  disabled={busy || !input.trim() || over}
                  aria-label="Send"
                >
                  {busy ? <span className="chat-send-spin" /> : '↑'}
                </button>
              </div>
              <div className="chat-foot">
                <span className={over ? 'chat-count chat-count-over' : 'chat-count'}>
                  {input.length}/{CHAT_LIMITS.maxMessageChars}
                </span>
                <span className="chat-hint mono">contact details are excluded by design</span>
              </div>
            </form>
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}
