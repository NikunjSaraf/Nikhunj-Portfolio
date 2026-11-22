import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Boot } from '@/components/Boot';
import { LensSelect } from '@/components/LensSelect';
import { Cursor } from '@/components/Cursor';
import { SideRail } from '@/components/SideRail';
import { StatusBar } from '@/components/StatusBar';
import { TopBar } from '@/components/TopBar';
import { AskFab } from '@/components/AskFab';
import { Contact } from '@/sections/Contact';
import { Rail } from '@/components/Rail';
import { Detail } from '@/components/Detail';
import { Spotlight } from '@/components/Spotlight';
import { Hero } from '@/sections/Hero';
import { Intro } from '@/sections/Intro';
import { Outro } from '@/sections/Outro';
import { rails, type Card } from '@/lib/catalog';
import { lensById, recallLens, rememberLens, type LensId } from '@/lib/lens';
import { setFocus, setProgress, setStage, useStage } from '@/lib/stage';

const Scene = lazy(() => import('@/components/Scene').then((m) => ({ default: m.Scene })));

const SESSION_KEY = 'portfolio.booted';

export default function App() {
  const { stage } = useStage();
  const [lens, setLens] = useState<LensId | null>(null);
  const [spotOpen, setSpotOpen] = useState(false);
  const [seed, setSeed] = useState<string | null>(null);
  const [card, setCard] = useState<Card | null>(null);

  // The boot sequence is an arrival, not a toll booth: once per tab, and a
  // returning visitor with a remembered lens goes straight to the console.
  useEffect(() => {
    let booted = false;
    try {
      booted = sessionStorage.getItem(SESSION_KEY) === '1';
    } catch {
      /* storage blocked — show the sequence, it is only four seconds */
    }
    const remembered = recallLens();
    if (booted && remembered) {
      setLens(remembered);
      setStage('console');
      setFocus(2);
    }
  }, []);

  const ordered = useMemo(() => {
    const l = lens ? lensById.get(lens) : null;
    if (!l) return rails;
    const byId = new Map(rails.map((r) => [r.id, r]));
    return l.order.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
  }, [lens]);

  const ask = useCallback((question: string) => {
    setSeed(question || null);
    setSpotOpen(true);
  }, []);

  const closeSpot = useCallback(() => {
    setSpotOpen(false);
    setSeed(null);
  }, []);

  const pickLens = useCallback((id: LensId) => {
    setLens(id);
    rememberLens(id);
    setStage('console');
    setFocus(2);
  }, []);

  // Scroll drives both the camera station and the progress ring. One passive
  // listener, both derived from the same measurement.
  useEffect(() => {
    if (stage !== 'console') return;
    const onScroll = () => {
      const max = document.body.scrollHeight - innerHeight;
      const p = max > 0 ? Math.min(1, scrollY / max) : 0;
      setProgress(p);

      const marks = ['hero', ...ordered.map((r) => r.id), 'contact'];
      let active = 0;
      for (let i = 0; i < marks.length; i += 1) {
        const el = document.getElementById(marks[i]!);
        if (el && el.getBoundingClientRect().top <= innerHeight * 0.45) active = i;
      }
      setFocus(2 + active);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [stage, ordered]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (stage === 'console') setSpotOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage]);

  const dests = useMemo(
    () => [
      { id: 'hero', label: 'Top' },
      ...ordered.map((r) => ({
        id: r.id,
        label: r.title
          .replace('Where he has worked', 'Work')
          .replace('Things he has built', 'Built')
          .replace('What he works with', 'Stack'),
      })),
      { id: 'contact', label: 'Contact' },
    ],
    [ordered],
  );

  return (
    <>
      <Suspense fallback={null}>
        <Scene />
      </Suspense>
      <div className="grain" aria-hidden="true" />
      <Cursor />

      {/*
        Stages are rendered directly, NOT through AnimatePresence.

        They were, with mode="wait", which defers mounting the next stage
        until the previous one's exit animation reports completion. When that
        callback never fired the whole site stranded: the store said "lens",
        the boot screen sat at opacity 0, and nothing else ever mounted — a
        black page with no error.

        Whether the site is usable must not depend on an animation finishing.
        The fade-in is CSS now, and a stage that fails to animate still
        appears.
      */}
      {stage === 'boot' && (
        <Boot
          onDone={() => {
            try {
              sessionStorage.setItem(SESSION_KEY, '1');
            } catch {
              /* storage blocked; the sequence simply shows again next tab */
            }
            setStage('lens');
            setFocus(1);
          }}
        />
      )}
      {stage === 'lens' && <LensSelect onPick={pickLens} />}

      {stage === 'console' && (
        <motion.div
          className="console"
          initial={{ opacity: 0, scale: 1.015 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
        >
          <TopBar
            dests={dests}
            lens={lens}
            onChangeLens={() => {
              setStage('lens');
              setFocus(1);
            }}
          />
          <SideRail
            dests={dests}
            lens={lens ?? 'curious'}
            onChangeLens={() => {
              setStage('lens');
              setFocus(1);
            }}
          />

          <main className="main">
            <Hero onAsk={ask} lens={lens} />
            <Intro onAsk={ask} />

            <div className="rails">
              {ordered.map((rail, i) => (
                <Rail key={rail.id} rail={rail} index={i + 1} onOpen={setCard} onAsk={ask} />
              ))}
            </div>

            <Contact onAsk={ask} />
            <Outro onAsk={ask} />
          </main>

          <AskFab onClick={() => ask('')} />

          <StatusBar />
        </motion.div>
      )}

      <Detail card={card} onClose={() => setCard(null)} onAsk={ask} />
      <Spotlight
        open={spotOpen}
        seed={seed}
        lens={lens}
        onClose={closeSpot}
        onOpenCard={(c) => {
          closeSpot();
          setCard(c);
        }}
      />
    </>
  );
}
