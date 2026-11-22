import { useEffect, useState } from 'react';
import { profile } from '@/lib/resume';

/**
 * The top chrome. Takes its destinations from the app rather than reading the
 * rails directly, so the order follows the chosen lens — otherwise picking
 * "Hiring" would reorder the page while the nav kept insisting on the old
 * sequence.
 */
export function TopBar({
  dests,
  onAsk,
}: {
  dests: Array<{ id: string; label: string }>;
  onAsk: () => void;
}) {
  const [solid, setSolid] = useState(false);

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

      <button className="topbar-ask" onClick={onAsk}>
        <span className="topbar-ask-mark">◈</span>
        Ask
        <kbd className="mono">⌘K</kbd>
      </button>
    </header>
  );
}
