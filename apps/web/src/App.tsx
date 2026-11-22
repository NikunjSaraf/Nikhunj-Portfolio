import { lazy, Suspense, useEffect, useState } from 'react';

/**
 * three.js is ~266kB gzipped — more than the rest of the app combined, for a
 * decorative background. Loading it lazily means the content paints first and
 * the scene fades in behind it. Nothing on the page depends on it.
 */
const Scene = lazy(() => import('@/components/Scene').then((m) => ({ default: m.Scene })));
import { Nav } from '@/components/Nav';
import { Chat } from '@/components/Chat';
import { Hero } from '@/sections/Hero';
import { About } from '@/sections/About';
import { Experience } from '@/sections/Experience';
import { Projects } from '@/sections/Projects';
import { Skills } from '@/sections/Skills';
import { Background } from '@/sections/Background';
import { Footer } from '@/sections/Footer';

export default function App() {
  const [chatOpen, setChatOpen] = useState(false);
  const [pastHero, setPastHero] = useState(false);
  const open = () => setChatOpen(true);

  // The floating button only appears once the hero's own call to action has
  // scrolled away, so there are never two competing invitations on screen.
  useEffect(() => {
    const onScroll = () => setPastHero(window.scrollY > window.innerHeight * 0.75);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <>
      <Suspense fallback={null}>
        <Scene />
      </Suspense>
      <a href="#about" className="sr-only">
        Skip to content
      </a>
      <Nav onOpenChat={open} />
      <main className={chatOpen ? 'main main-shifted' : 'main'}>
        <Hero onOpenChat={open} />
        <About />
        <Experience />
        <Projects />
        <Skills />
        <Background />
        <Footer onOpenChat={open} />
      </main>
      <Chat open={chatOpen} onClose={() => setChatOpen(false)} />
      {!chatOpen && (
        <button
          className={`chat-fab ${pastHero ? 'chat-fab-visible' : ''}`}
          onClick={open}
          aria-label="Ask the assistant"
        >
          <span className="chat-fab-mark">◈</span>
          <span className="chat-fab-label">Ask me anything</span>
        </button>
      )}
    </>
  );
}
