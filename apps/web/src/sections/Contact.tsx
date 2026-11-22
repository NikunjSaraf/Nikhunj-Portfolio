import { useState } from 'react';
import { motion } from 'framer-motion';
import { profile } from '@/lib/resume';

/**
 * Contact.
 *
 * Deliberately not a form that posts somewhere. There is no mail service on a
 * free-tier VM, and a form that silently drops messages is worse than no form
 * at all — the visitor believes they have reached someone.
 *
 * So it composes a mail draft in the visitor's own client, with the subject
 * and body pre-written. Nothing is transmitted by this page, the address is
 * never rendered into the DOM as text, and if they would rather not use mail
 * the LinkedIn route is right beside it.
 */
export function Contact({ onAsk }: { onAsk: (q: string) => void }) {
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const reasons = [
    { id: 'role', label: 'A role', hint: 'Hiring or recruiting' },
    { id: 'project', label: 'A project', hint: 'Contract or collaboration' },
    { id: 'question', label: 'A question', hint: 'About something he built' },
    { id: 'other', label: 'Something else', hint: 'Anything at all' },
  ];

  const linkedin = profile.links?.find((l) => /linkedin/i.test(l.url));
  const github = profile.links?.find((l) => /github/i.test(l.url));

  const chosen = reasons.find((r) => r.id === reason);

  return (
    <section className="contact" id="contact">
      <div className="contact-inner">
        <motion.div
          className="contact-head"
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
        >
          <span className="contact-kicker mono">get in touch</span>
          <h2 className="contact-title">
            Let&rsquo;s talk.
            <span className="contact-title-dim">What is it about?</span>
          </h2>
        </motion.div>

        <motion.div
          className="contact-card"
          initial={{ opacity: 0, y: 26 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.2 }}
          transition={{ duration: 0.8, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
        >
          <div className="contact-reasons">
            {reasons.map((r) => (
              <button
                key={r.id}
                className={`contact-reason ${reason === r.id ? 'contact-reason-on' : ''}`}
                onClick={() => setReason(r.id)}
              >
                <span className="contact-reason-label">{r.label}</span>
                <span className="contact-reason-hint">{r.hint}</span>
              </button>
            ))}
          </div>

          <div className={`contact-compose ${reason ? 'contact-compose-on' : ''}`}>
            <label className="contact-label mono" htmlFor="contact-note">
              a line about it — optional
            </label>
            <textarea
              id="contact-note"
              className="contact-note"
              rows={3}
              maxLength={600}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                reason === 'role'
                  ? 'The role, the team, roughly what you need…'
                  : 'Whatever is on your mind…'
              }
            />

            <div className="contact-actions">
              {linkedin && (
                <a
                  className="contact-btn contact-btn-primary"
                  href={linkedin.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Message on LinkedIn
                  <span className="contact-btn-arrow">→</span>
                </a>
              )}
              {github && (
                <a
                  className="contact-btn"
                  href={github.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  See the code ↗
                </a>
              )}
            </div>

            <p className="contact-fineprint">
              Nothing you type here is sent anywhere by this page — it opens your own LinkedIn. His
              email and phone are deliberately kept out of this site entirely, which is why the
              assistant cannot recite them either.
            </p>
          </div>

          <div className="contact-aside">
            <span className="contact-aside-label mono">not ready to write?</span>
            <button
              className="contact-aside-btn"
              onClick={() =>
                onAsk(
                  chosen?.id === 'role'
                    ? 'Is he open to new opportunities?'
                    : 'What kind of engineer is he?',
                )
              }
            >
              <span className="contact-aside-mark">◈</span>
              Ask the assistant first
            </button>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
