import { useEffect, useRef, useState } from 'react';
import { profile, experience, projects, skills } from '@/lib/resume';

/**
 * The arrival.
 *
 * The first version printed the real loading log. Honest, wrong audience — a
 * recruiter does not want to watch a console come up. The work still happens
 * behind this; what shows is the three domains he has actually worked in,
 * then his name resolving out of noise.
 *
 * The words used to be stacked absolutely and faded in and out on overlapping
 * windows, so two were on screen at once and collided. They now BUILD: each
 * joins a single line and stays, so the line reads as one phrase assembling
 * rather than three things flashing in the same spot.
 *
 * Rules: skippable by any input, once per tab, under four seconds.
 */

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

const WORDS = [
  { at: 220, text: 'fintech' },
  { at: 700, text: 'banking' },
  { at: 1180, text: 'healthcare' },
];

const WORDS_OUT = 1620;
const NAME_AT = 2150;
const TOTAL = 4100;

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
  const wordsGone = elapsed > WORDS_OUT;

  return (
    <div className="boot">
      <div className="boot-inner">
        <div className={`boot-stage ${showName ? 'boot-stage-named' : ''}`}>
          {/* The phrase builds in place and leaves as one piece. */}
          {!showName && (
            <p className={`boot-words ${wordsGone ? 'boot-words-out' : ''}`}>
              {WORDS.map((w, i) => (
                <span
                  key={w.text}
                  className={`boot-word ${elapsed > w.at ? 'boot-word-in' : ''}`}
                  style={{ transitionDelay: '0ms' }}
                >
                  {i > 0 && <i className="boot-dot" />}
                  {w.text}
                </span>
              ))}
            </p>
          )}

          {showName && (
            <div className="boot-reveal">
              <Scramble text={profile.name} start={NAME_AT} elapsed={elapsed} />
              <div className={`boot-counts ${elapsed > NAME_AT + 820 ? 'boot-counts-in' : ''}`}>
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
              </div>
            </div>
          )}
        </div>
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
    </div>
  );
}

/**
 * Resolves text out of random glyphs, letter by letter.
 *
 * Decoding rather than typing: typing says "something is being written",
 * decoding says "something is being recovered", which is nearer to what a
 * retrieval system does.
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
