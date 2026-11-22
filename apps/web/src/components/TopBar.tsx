import { useEffect, useState } from 'react';
import { profile } from '@/lib/resume';
import { lensById, type LensId } from '@/lib/lens';

/**
 * The top chrome.
 *
 * The Ask button used to live here and now floats on the right edge instead,
 * so this bar carries the one control that was previously hard to find: the
 * lens. Choosing "Hiring" and then having no visible way back was the worst
 * kind of dead end — a decision the interface took and would not return.
 */
export function TopBar({
  dests,
  lens,
  onChangeLens,
}: {
  dests: Array<{ id: string; label: string }>;
  lens: LensId | null;
  onChangeLens: () => void;
}) {
  const [solid, setSolid] = useState(false);
  const current = lens ? lensById.get(lens) : null;

  useEffect(() => {
    const onScroll = () => setSolid(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header className={`topbar ${solid ? 'topbar-solid' : ''}`}>
      <a href="#hero" className="topbar-brand">
        <span className="topbar-mark">◈</span>
        <span className="topbar-name">{profile.name}</span>
      </a>

      <nav className="topbar-nav" aria-label="Sections">
        {dests.slice(1, -1).map((d) => (
          <a key={d.id} href={`#${d.id}`} className="topbar-link">
            {d.label}
          </a>
        ))}
      </nav>

      <button className="topbar-lens" onClick={onChangeLens} title="Change who's asking">
        <span className="topbar-lens-mark">{current?.mark ?? '◈'}</span>
        <span className="topbar-lens-label">{current?.label ?? 'Choose view'}</span>
        <span className="topbar-lens-swap mono">switch</span>
      </button>
    </header>
  );
}
