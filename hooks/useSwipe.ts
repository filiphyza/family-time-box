import { useRef, type TouchEvent } from 'react';

const SWIPE_DISTANCE = 60;

/** One finger moved sideways. Up and down stays scrolling, and a zoomed page keeps its panning. */
export const useSwipe = (onPrevious?: () => void, onNext?: () => void) => {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (event: TouchEvent) => {
      const zoomed = (window.visualViewport?.scale ?? 1) > 1.01;
      start.current = event.touches.length === 1 && !zoomed ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
    },
    onTouchCancel: () => { start.current = null; },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current, to = event.changedTouches[0];
      start.current = null;
      if (!from || !to) return;
      const x = to.clientX - from.x, y = to.clientY - from.y;
      if (Math.abs(x) < SWIPE_DISTANCE || Math.abs(x) < 2 * Math.abs(y)) return;
      if (x > 0) onPrevious?.(); else onNext?.();
    },
  };
};
