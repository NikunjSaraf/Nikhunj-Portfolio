import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Hero } from '@/sections/Hero';
import { Intro } from '@/sections/Intro';
import { Outro } from '@/sections/Outro';
import { Rail } from '@/components/Rail';
import { Detail } from '@/components/Detail';
import { Spotlight } from '@/components/Spotlight';
import { TopBar } from '@/components/TopBar';
import { rails, type Card } from '@/lib/catalog';

/**
 * three.js is ~266kB gzipped — more than the rest of the app combined, for a
 * decorative background. Lazy so content paints first.
 */
const Scene = lazy(() => import('@/components/Scene').then((m) => ({ default: m.Scene })));

export default function App() {
  const [spotOpen, setSpotOpen] = useState(false);
  const [seed, setSeed] = useState<string | null>(null);
  const [card, setCard] = useState<Card | null>(null);

  const ask = useCallback((question: string) => {
    setSeed(question || null);
    setSpotOpen(true);
  }, []);

  const closeSpot = useCallback(() => {
    setSpotOpen(false);
    setSeed(null);
  }, []);

  // ⌘K / Ctrl+K opens the assistant from anywhere. The shortcut is advertised
  // on the hero button and in the top bar, so it is discoverable rather than
  // a secret for people who happen to try it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSpotOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <Suspense fallback={null}>
        <Scene />
      </Suspense>
      <div className="grain" aria-hidden="true" />

      <TopBar onAsk={() => ask('')} />

      <main className="main">
        <Hero onAsk={ask} />
        <Intro onAsk={ask} />

        <div className="rails">
          {rails.map((rail, i) => (
            <Rail key={rail.id} rail={rail} index={i + 1} onOpen={setCard} onAsk={ask} />
          ))}
        </div>

        <Outro onAsk={ask} />
      </main>

      <Detail card={card} onClose={() => setCard(null)} onAsk={ask} />
      <Spotlight
        open={spotOpen}
        seed={seed}
        onClose={closeSpot}
        onOpenCard={(c) => {
          closeSpot();
          setCard(c);
        }}
      />
    </>
  );
}
