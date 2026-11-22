import { useEffect, useState } from 'react';
import { useStage } from '@/lib/stage';
import { lensById, type LensId } from '@/lib/lens';

interface Dest {
  id: string;
  label: string;
}

/**
 * The persistent navigator down the left edge.
 *
 * It is the thing that makes the site feel like somewhere you are rather than
 * a document you scroll: a fixed frame around a moving view, with your
 * position in it always visible. The dot does not just highlight — it tracks,
 * and the ring fills as you go.
 */
export function SideRail({
  dests,
  lens,
  onChangeLens,
}: {
  dests: Dest[];
  lens: LensId;
  onChangeLens: () => void;
}) {
  const { focus, progress } = useStage();
  const [hovered, setHovered] = useState<string | null>(null);
  const current = lensById.get(lens);

  // focus 2 is the hero; rails start at 3. Map back to the dest index.
  const activeIndex = Math.max(0, Math.min(dests.length - 1, focus - 2));

  const C = 2 * Math.PI * 14;

  return (
    <aside className="siderail" aria-label="Navigator">
      <button className="siderail-lens" onClick={onChangeLens} title="Change who's asking">
        <span className="siderail-lens-mark">{current?.mark ?? '◈'}</span>
        <span className="siderail-lens-label mono">{current?.label}</span>
      </button>

      <div className="siderail-ring" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="32" height="32">
          <circle className="siderail-ring-track" cx="16" cy="16" r="14" />
          <circle
            className="siderail-ring-fill"
            cx="16"
            cy="16"
            r="14"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - progress)}
          />
        </svg>
        <span className="siderail-ring-pct mono">{Math.round(progress * 100)}</span>
      </div>

      <nav className="siderail-nav">
        {dests.map((d, i) => (
          <a
            key={d.id}
            href={`#${d.id}`}
            className={`siderail-dot ${i === activeIndex ? 'siderail-dot-on' : ''}`}
            onMouseEnter={() => setHovered(d.id)}
            onMouseLeave={() => setHovered(null)}
          >
            <span className="siderail-dot-mark" />
            <span
              className={`siderail-dot-label ${hovered === d.id ? 'siderail-dot-label-on' : ''}`}
            >
              {d.label}
            </span>
          </a>
        ))}
      </nav>

      <div className="siderail-foot mono" aria-hidden="true">
        <Clock />
      </div>
    </aside>
  );
}

/**
 * A live clock in the visitor's own timezone, next to Nikhunj's.
 *
 * It is the one honest "live" element available — no fake telemetry — and two
 * clocks beside each other say something real about hiring someone in Pune.
 */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000 * 30);
    return () => clearInterval(id);
  }, []);

  const fmt = (tz?: string) =>
    new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: tz,
    }).format(now);

  return (
    <>
      <span className="siderail-clock">
        <span className="siderail-clock-tz">IST</span>
        {fmt('Asia/Kolkata')}
      </span>
      <span className="siderail-clock siderail-clock-you">
        <span className="siderail-clock-tz">you</span>
        {fmt()}
      </span>
    </>
  );
}
