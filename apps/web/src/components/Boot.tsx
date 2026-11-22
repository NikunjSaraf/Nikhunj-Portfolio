import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { profile, experience, projects, skills } from '@/lib/resume';

/**
 * The arrival.
 *
 * An earlier version showed the real loading log — "indexing experience …
 * 4 roles". It was honest but wrong for the audience: a recruiter does not
 * want to watch a console boot. The work still happens, it just happens
 * behind something worth looking at.
 *
 * What replaces it is still true. The three words are the domains he has
 * actually worked in, and the counts come from the resume, not from a
 * decorative loop.
 *
 * Rules it must obey or it becomes an obstacle: skippable by any input, shown
 * once per tab, and under four seconds.
 */

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

const WORDS = [
  { at: 150, text: 'fintech' },
  { at: 700, text: 'banking' },
  { at: 1250, text: 'healthcare' },
];

const NAME_AT = 1900;
const TOTAL = 3900;

export function Boot({ onDone }: { onDone: () => void }) {
  const [elapsed, setElapsed] = useState(0);
  const done = useRef(false);

  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone();
  };

  useEffect(() => {
    const started = performance.now();
    let raf = 0;
    const tick = () => {
      const t = performance.now() - started;
      setElapsed(t);
      if (t > TOTAL) {
        finish();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const skip = () => finish();
    window.addEventListener('keydown', skip);
    window.addEventListener('pointerdown', skip);
    window.addEventListener('wheel', skip, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', skip);
      window.removeEventListener('pointerdown', skip);
      window.removeEventListener('wheel', skip);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showName = elapsed > NAME_AT;

  return (
    <motion.div
      className="boot"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, filter: 'blur(16px)', scale: 1.03 }}
      transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="boot-inner">
        {/* Each word rises, holds, and leaves before the next arrives, so they
            read as a sequence rather than a list. */}
        {!showName && (
          <div className="boot-words">
            {WORDS.map((w) => {
              const t = elapsed - w.at;
              if (t < 0 || t > 760) return null;
              return (
                <motion.span
                  key={w.text}
                  className="boot-word"
                  initial={{ opacity: 0, y: 18, filter: 'blur(10px)' }}
                  animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                >
                  {w.text}
                </motion.span>
              );
            })}
          </div>
        )}

        {showName && (
          <div className="boot-reveal">
            <Scramble text={profile.name} start={NAME_AT} elapsed={elapsed} />

            <motion.div
              className="boot-counts"
              initial={{ opacity: 0, y: 10 }}
              animate={{
                opacity: elapsed > NAME_AT + 850 ? 1 : 0,
                y: elapsed > NAME_AT + 850 ? 0 : 10,
              }}
              transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
            >
              <span>
                <b>{profile.yearsOfExperience ?? 6}+</b> years
              </span>
              <i />
              <span>
                <b>{experience.length}</b> companies
              </span>
              <i />
              <span>
                <b>{projects.length}</b> projects
              </span>
              <i />
              <span>
                <b>{skills.length}</b> technologies
              </span>
            </motion.div>
          </div>
        )}
      </div>

      <button className="boot-skip mono" onClick={finish}>
        skip
      </button>

      <div className="boot-progress">
        <span
          className="boot-progress-fill"
          style={{ width: `${Math.min(100, (elapsed / TOTAL) * 100)}%` }}
        />
      </div>
    </motion.div>
  );
}

/**
 * Resolves text out of random glyphs, letter by letter.
 *
 * Decoding rather than typing: typing says "something is being written",
 * decoding says "something is being recovered", which is nearer to what a
 * retrieval system actually does.
 */
function Scramble({ text, start, elapsed }: { text: string; start: number; elapsed: number }) {
  const t = Math.max(0, elapsed - start);
  const settled = Math.floor(t / 58);
  const split = text.indexOf(' ');

  return (
    <h1 className="boot-name">
      {text.split('').map((ch, i) => {
        if (ch === ' ') return <span key={i}>&nbsp;</span>;
        if (i < settled) {
          return (
            <span key={i} className={i > split ? 'boot-name-lit' : undefined}>
              {ch}
            </span>
          );
        }
        if (i > settled + 4)
          return (
            <span key={i} className="boot-name-void">
              &nbsp;
            </span>
          );
        return (
          <span key={i} className="boot-name-noise">
            {GLYPHS[(i * 7 + Math.floor(t / 42)) % GLYPHS.length]}
          </span>
        );
      })}
    </h1>
  );
}
