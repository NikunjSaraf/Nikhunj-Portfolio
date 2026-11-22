import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { profile, resume, skills, experience, projects } from '@/lib/resume';

/**
 * The arrival.
 *
 * A portfolio that drops you straight into content gives you nothing to have
 * arrived FROM. This is four seconds of passage: a system reporting that it is
 * coming up, then the name resolving out of noise.
 *
 * Three rules it has to obey or it becomes an obstacle:
 *   - skippable at any moment, by any key, click or scroll
 *   - shown once per session, not on every navigation
 *   - every line is TRUE — real counts from the real resume, not fake telemetry
 */

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/\\<>[]{}=+*#%@';

interface Line {
  at: number;
  label: string;
  value: string;
}

export function Boot({ onDone }: { onDone: () => void }) {
  const [elapsed, setElapsed] = useState(0);
  const done = useRef(false);

  const lines: Line[] = [
    { at: 260, label: 'loading content model', value: `v${resume.version}` },
    { at: 620, label: 'indexing experience', value: `${experience.length} roles` },
    { at: 900, label: 'indexing projects', value: `${projects.length} entries` },
    { at: 1180, label: 'indexing capabilities', value: `${skills.length} skills` },
    { at: 1500, label: 'embedding model', value: 'bge-small · local' },
    { at: 1820, label: 'contact details', value: 'excluded' },
    { at: 2150, label: 'assistant', value: 'ready' },
  ];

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
      if (t > 4200) {
        finish();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // Any input at all skips. Someone who has seen it once should never be
    // held by it again, and someone impatient should not have to find a button.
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

  const visible = lines.filter((l) => elapsed > l.at);
  const nameAt = 2400;

  return (
    <motion.div
      className="boot"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, filter: 'blur(14px)' }}
      transition={{ duration: 0.75, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="boot-inner">
        <ul className="boot-log">
          {visible.map((l) => (
            <motion.li
              key={l.label}
              className="boot-line"
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.3 }}
            >
              <span className="boot-ok">✓</span>
              <span className="boot-label">{l.label}</span>
              <span className="boot-dots" />
              <span className="boot-value">{l.value}</span>
            </motion.li>
          ))}
          {elapsed < nameAt && <li className="boot-line boot-cursor">▌</li>}
        </ul>

        {elapsed > nameAt && (
          <div className="boot-reveal">
            <Scramble text={profile.name} start={nameAt} elapsed={elapsed} />
            <motion.p
              className="boot-sub mono"
              initial={{ opacity: 0 }}
              animate={{ opacity: elapsed > nameAt + 900 ? 1 : 0 }}
              transition={{ duration: 0.5 }}
            >
              {profile.headline}
            </motion.p>
          </div>
        )}
      </div>

      <button className="boot-skip mono" onClick={finish}>
        skip <span className="boot-skip-key">esc</span>
      </button>

      <div className="boot-progress">
        <span
          className="boot-progress-fill"
          style={{ width: `${Math.min(100, (elapsed / 4200) * 100)}%` }}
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
  const perChar = 55;
  const settled = Math.floor(t / perChar);

  return (
    <h1 className="boot-name">
      {text.split('').map((ch, i) => {
        if (ch === ' ') return <span key={i}>&nbsp;</span>;
        if (i < settled) {
          return (
            <span key={i} className={i >= text.indexOf(' ') ? 'boot-name-lit' : ''}>
              {ch}
            </span>
          );
        }
        if (i > settled + 5)
          return (
            <span key={i} className="boot-name-void">
              &nbsp;
            </span>
          );
        return (
          <span key={i} className="boot-name-noise">
            {GLYPHS[(i * 7 + Math.floor(t / 40)) % GLYPHS.length]}
          </span>
        );
      })}
    </h1>
  );
}
