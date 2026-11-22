import { useRef, type ReactNode } from 'react';

/**
 * Pointer-reactive 3D tilt.
 *
 * Written against CSS custom properties and transforms rather than React
 * state: a card that re-renders on every pointermove would drop frames with
 * twelve of them on screen. Nothing here touches the React tree.
 */
export function Tilt({
  children,
  className,
  max = 7,
}: {
  children: ReactNode;
  className?: string;
  max?: number;
}) {
  const el = useRef<HTMLDivElement>(null);

  const move = (e: React.PointerEvent) => {
    const node = el.current;
    if (!node) return;
    const r = node.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    node.style.setProperty('--rx', `${(-py * max).toFixed(2)}deg`);
    node.style.setProperty('--ry', `${(px * max).toFixed(2)}deg`);
    // Feeds the specular sheen so the highlight tracks the pointer.
    node.style.setProperty('--mx', `${((px + 0.5) * 100).toFixed(1)}%`);
    node.style.setProperty('--my', `${((py + 0.5) * 100).toFixed(1)}%`);
  };

  const reset = () => {
    const node = el.current;
    if (!node) return;
    node.style.setProperty('--rx', '0deg');
    node.style.setProperty('--ry', '0deg');
  };

  return (
    <div ref={el} className={`tilt ${className ?? ''}`} onPointerMove={move} onPointerLeave={reset}>
      {children}
    </div>
  );
}
