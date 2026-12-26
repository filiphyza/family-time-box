import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

const MAX_ZOOM = 8;
const STEP = 1.5;
const DOUBLE_TAP_ZOOM = 2.5;
const DRAG_START = 8; // px a finger may wander and still tap

/**
 * Zooms the pages inside a scroller by two fingers, Ctrl and the wheel, a double tap or buttons. The pages
 * really grow (through --doc-zoom), so the scroller moves around them and on to the next page as always.
 */
export const usePageZoom = (scroller: RefObject<HTMLDivElement | null>, onZoom: () => void) => {
  const zoom = useRef(1);
  const [percent, setPercent] = useState(100);
  const zoomed = useRef(onZoom);
  zoomed.current = onZoom;
  const frame = useRef(0);

  /** Zooms so that the point (in window coordinates) stays where it is. */
  const zoomAt = useCallback((value: number, clientX?: number, clientY?: number) => {
    const element = scroller.current!;
    const next = Math.min(MAX_ZOOM, Math.max(1, value)), ratio = next / zoom.current;
    if (ratio === 1) return;
    const area = element.getBoundingClientRect();
    const x = clientX === undefined ? element.clientWidth / 2 : clientX - area.left;
    const y = clientY === undefined ? element.clientHeight / 2 : clientY - area.top;
    const left = (element.scrollLeft + x) * ratio - x, top = (element.scrollTop + y) * ratio - y;
    zoom.current = next;
    zoomed.current();
    // Snapping to whole pages would pull a zoomed page away from under the finger.
    element.style.scrollSnapType = next > 1 ? 'none' : '';
    element.style.cursor = next > 1 ? 'grab' : '';
    element.style.setProperty('--doc-zoom', String(next));
    element.scrollTo({ left, top, behavior: 'instant' });
    setPercent(Math.round(next * 100));
  }, [scroller]);

  const glide = useCallback((to: number, clientX?: number, clientY?: number) => {
    cancelAnimationFrame(frame.current);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { zoomAt(to, clientX, clientY); return; }
    const from = zoom.current, target = Math.min(MAX_ZOOM, Math.max(1, to)), start = performance.now();
    const step = (now: number) => {
      const part = Math.min(1, Math.max(0, (now - start) / 180));
      zoomAt(part === 1 ? target : from * (target / from) ** part, clientX, clientY);
      if (part < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }, [zoomAt]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // React's own wheel and touch listeners are passive and cannot keep the app from zooming.
  useEffect(() => {
    const element = scroller.current!;
    let fingers: { x: number; y: number; spread: number } | null = null;
    const measure = ({ touches: [a, b] }: TouchEvent) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, spread: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) });
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return; // the wheel alone turns the pages
      event.preventDefault();
      cancelAnimationFrame(frame.current);
      const delta = event.deltaY * (event.deltaMode === 1 ? 20 : 1);
      zoomAt(zoom.current * Math.exp(-Math.max(-50, Math.min(50, delta)) * 0.01), event.clientX, event.clientY);
    };
    const onTouch = (event: TouchEvent) => {
      if (event.touches.length !== 2) { fingers = null; return; }
      if (event.cancelable) event.preventDefault();
      const now = measure(event), before = fingers;
      fingers = now;
      if (event.type !== 'touchmove' || !before) { cancelAnimationFrame(frame.current); return; }
      if (event.cancelable) element.scrollBy({ left: before.x - now.x, top: before.y - now.y, behavior: 'instant' }); // otherwise the browser is scrolling already
      zoomAt(zoom.current * now.spread / before.spread, now.x, now.y);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    const types = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
    for (const type of types) element.addEventListener(type, onTouch, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
      for (const type of types) element.removeEventListener(type, onTouch);
    };
  }, [scroller, zoomAt]);

  // A mouse drags a zoomed page; fingers scroll it by themselves. Two quick taps zoom in, and out again.
  const press = useRef<{ id: number; x: number; y: number; lastX: number; lastY: number; moved: boolean } | null>(null);
  const lastTap = useRef({ x: 0, y: 0, time: 0 });
  const handlers = {
    onPointerDown: (event: PointerEvent) => {
      if (!event.isPrimary) { press.current = null; return; }
      const area = scroller.current!.getBoundingClientRect();
      const onScrollbar = event.clientX > area.left + scroller.current!.clientWidth || event.clientY > area.top + scroller.current!.clientHeight;
      press.current = event.button === 0 && !onScrollbar ? { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false } : null;
    },
    onPointerMove: (event: PointerEvent) => {
      const from = press.current;
      if (!from || from.id !== event.pointerId) return;
      if (!from.moved) {
        if (Math.hypot(event.clientX - from.x, event.clientY - from.y) < DRAG_START) return;
        from.moved = true;
        if (event.pointerType === 'mouse' && zoom.current > 1) scroller.current!.setPointerCapture(event.pointerId);
      }
      if (event.pointerType === 'mouse' && zoom.current > 1) scroller.current!.scrollBy({ left: from.lastX - event.clientX, top: from.lastY - event.clientY, behavior: 'instant' });
      from.lastX = event.clientX; from.lastY = event.clientY;
    },
    onPointerCancel: () => { press.current = null; },
    onPointerUp: (event: PointerEvent) => {
      const from = press.current;
      press.current = null;
      if (!from || from.moved || from.id !== event.pointerId) return;
      const { x, y, time } = lastTap.current;
      if (event.timeStamp - time < 300 && Math.hypot(event.clientX - x, event.clientY - y) < 30) {
        lastTap.current.time = 0;
        glide(zoom.current > 1 ? 1 : DOUBLE_TAP_ZOOM, event.clientX, event.clientY);
      } else lastTap.current = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    },
  };

  return {
    percent, zoomed: percent > 100, most: percent >= MAX_ZOOM * 100, handlers,
    zoomIn: () => glide(zoom.current * STEP), zoomOut: () => glide(zoom.current / STEP), reset: () => glide(1),
  };
};
