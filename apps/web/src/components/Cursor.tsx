import { useEffect, useRef, useState } from 'react';

/**
 * A custom cursor: a small dot with a ring that lags behind it.
 *
 * Only on devices with a real pointer — it is hidden entirely on touch, where
 * it would be a permanently stuck dot in a corner. The ring grows over
 * anything interactive, which gives the whole interface a sense of being
 * handled rather than clicked at.
 */
export function Cursor() {
  const dot = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

    const pos = { x: innerWidth / 2, y: innerHeight / 2 };
    const lag = { ...pos };
    let raf = 0;

    const move = (e: PointerEvent) => {
      pos.x = e.clientX;
      pos.y = e.clientY;
      if (!visible) setVisible(true);

      // Anything clickable gets the bigger ring. Checking on move rather than
      // binding listeners to every element keeps this O(1) as the DOM grows.
      const el = e.target as HTMLElement | null;
      setActive(Boolean(el?.closest('a, button, [role="button"], input, textarea')));
    };

    const leave = () => setVisible(false);

    const tick = () => {
      lag.x += (pos.x - lag.x) * 0.16;
      lag.y += (pos.y - lag.y) * 0.16;
      if (dot.current) dot.current.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
      if (ring.current) ring.current.style.transform = `translate3d(${lag.x}px, ${lag.y}px, 0)`;
      raf = requestAnimationFrame(tick);
    };

    window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerleave', leave);
    document.body.classList.add('has-cursor');
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      document.removeEventListener('pointerleave', leave);
      document.body.classList.remove('has-cursor');
    };
  }, [visible]);

  return (
    <>
      <div
        ref={ring}
        className={`cursor-ring ${active ? 'cursor-ring-active' : ''} ${visible ? '' : 'cursor-hidden'}`}
        aria-hidden="true"
      />
      <div
        ref={dot}
        className={`cursor-dot ${visible ? '' : 'cursor-hidden'}`}
        aria-hidden="true"
      />
    </>
  );
}
