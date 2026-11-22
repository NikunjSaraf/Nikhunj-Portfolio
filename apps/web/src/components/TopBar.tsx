import { useEffect, useState } from 'react';
import { profile } from '@/lib/resume';
import { rails } from '@/lib/catalog';

export function TopBar({ onAsk }: { onAsk: () => void }) {
  const [solid, setSolid] = useState(false);

  useEffect(() => {
    const onScroll = () => setSolid(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header className={`topbar ${solid ? 'topbar-solid' : ''}`}>
      <a href="#top" className="topbar-brand">
        <span className="topbar-mark">◈</span>
        <span className="topbar-name">{profile.name}</span>
      </a>

      <nav className="topbar-nav" aria-label="Sections">
        {rails.map((r) => (
          <a key={r.id} href={`#${r.id}`} className="topbar-link">
            {r.title
              .replace('Where he has worked', 'Work')
              .replace('Things he has built', 'Built')
              .replace('What he works with', 'Stack')}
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
