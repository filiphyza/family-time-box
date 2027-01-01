import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import type { Language } from '../types';
import { translations } from '../utils/translations';
import { PHONE_QUERY, useMediaQuery } from '../hooks/useMediaQuery';

const MAX_ZOOM = 8;
const STEP = 1.5;
const DOUBLE_TAP_ZOOM = 2.5;
const DRAG_START = 8; // px a finger may wander and still tap

/** Marks on the photo use this to keep their size while the photo grows. */
export const UNZOOMED = 'scale(calc(1 / var(--zoom, 1)))';

/** Shows the point `middle` of the picture (in percent) in the middle of the stage; without one the picture stays where it is. */
export type MoveStage = (zoom: number, middle: { x: number; y: number } | null, animate: boolean) => void;

interface PhotoStageProps {
  src: string;
  standIn?: string; // a small copy of the same picture, shown in its place until `src` has arrived
  alt: string;
  language: Language;
  imageRef?: React.RefObject<HTMLImageElement | null>;
  imageClassName?: string;
  frame?: number; // px of border around the picture (drawn by imageClassName)
  className?: string; // sizes the stage
  contentClassName?: string;
  onContentClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  holdsPage?: boolean; // the stage fills the screen, so there is no page to scroll by dragging it
  tapToZoom?: boolean; // double tap or double click
  fill?: boolean; // small pictures (and thumbnails standing in) grow to fill the place
  onReady?: () => void; // the picture is on screen, or cannot be
  onZoomedChange?: (zoomed: boolean) => void;
  onPrevious?: () => void; // left out when there is nowhere to go
  onNext?: () => void;
  /** For two pictures that move together: `onMoved` says where this one was moved by hand, `moveRef` moves it without saying so. */
  onMoved?: (zoom: number, middle: { x: number; y: number }, animate: boolean) => void;
  moveRef?: React.RefObject<MoveStage | null>;
  /** Rendered below the photo, never over it, with the zoom buttons. */
  tools?: (zoom: React.ReactNode) => React.ReactNode;
  children?: React.ReactNode; // marks on the photo, positioned in percent
}

/**
 * The photo, as large as its place allows. Two fingers, the wheel, a double tap or the buttons zoom only
 * the photo; a zoomed photo is dragged around, and one at its normal size is swiped to the next.
 */
export const PhotoStage: React.FC<PhotoStageProps> = ({ src, standIn, alt, language, imageRef, imageClassName = '', frame = 0, className = '', contentClassName = '', onContentClick, holdsPage = false, tapToZoom = true, fill = false, onReady, onZoomedChange, onPrevious, onNext, onMoved, moveRef, tools, children }) => {
  const t = translations[language];
  const phone = useMediaQuery(PHONE_QUERY);
  const stage = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState<{ src: string; width: number; height: number } | null>(null);
  const [small, setSmall] = useState<{ src: string; width: number; height: number } | null>(null);
  const waiting = Boolean(standIn) && loaded?.src !== src;
  // Without a stand-in the picture before stays until the new one has arrived, as the browser does it.
  const natural = !waiting ? loaded : small?.src === standIn ? small : null;
  const [failed, setFailed] = useState(false);
  const [percent, setPercent] = useState(100);

  // Never larger than the picture itself until someone zooms in.
  const room = { width: Math.max(0, box.width - 2 * frame), height: Math.max(0, box.height - 2 * frame) };
  const fit = natural ? Math.min(fill || waiting ? Infinity : 1, room.width / natural.width, room.height / natural.height) : 0;
  const size = natural ? { width: natural.width * fit + 2 * frame, height: natural.height * fit + 2 * frame } : box;

  // Follows the fingers without rendering React on every move.
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  const latest = useRef({ box, size, holdsPage, phone, tapToZoom, onPrevious, onNext, onMoved });
  latest.current = { box, size, holdsPage, phone, tapToZoom, onPrevious, onNext, onMoved };
  const show = useCallback((next: { zoom: number; x: number; y: number }, animate = false, byHand = true) => {
    const { box, size, holdsPage } = latest.current;
    const zoom = Math.min(MAX_ZOOM, Math.max(1, next.zoom));
    const limit = (value: number, length: number, space: number) => {
      const most = Math.max(0, (length * zoom - space) / 2);
      return Math.min(most, Math.max(-most, value));
    };
    view.current = { zoom, x: limit(next.x, size.width, box.width), y: limit(next.y, size.height, box.height) };
    if (!content.current || !stage.current) return;
    content.current.style.transition = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'transform 180ms ease-out' : 'none';
    content.current.style.transform = `translate(${view.current.x}px, ${view.current.y}px) scale(${zoom})`;
    content.current.style.setProperty('--zoom', String(zoom));
    stage.current.style.touchAction = zoom > 1 || holdsPage ? 'none' : 'pan-y';
    stage.current.style.cursor = zoom > 1 ? 'grab' : '';
    setPercent(Math.round(zoom * 100));
    if (byHand && size.width && size.height) latest.current.onMoved?.(zoom, { x: 50 - view.current.x / (size.width * zoom) * 100, y: 50 - view.current.y / (size.height * zoom) * 100 }, animate);
  }, []);
  useLayoutEffect(() => {
    if (!moveRef) return;
    moveRef.current = (zoom, middle, animate) => {
      const { size } = latest.current, now = view.current;
      show(middle ? { zoom, x: (50 - middle.x) / 100 * size.width * zoom, y: (50 - middle.y) / 100 * size.height * zoom } : { zoom, x: now.x * zoom / now.zoom, y: now.y * zoom / now.zoom }, animate, false);
    };
    return () => { moveRef.current = null; };
  }, [moveRef, show]);
  /** Zooms so that the point (in window coordinates) stays where it is. */
  const zoomAt = useCallback((zoom: number, clientX?: number, clientY?: number, animate = false) => {
    const area = stage.current!.getBoundingClientRect();
    const x = clientX === undefined ? 0 : clientX - area.left - area.width / 2;
    const y = clientY === undefined ? 0 : clientY - area.top - area.height / 2;
    const now = view.current, to = Math.min(MAX_ZOOM, Math.max(1, zoom)), ratio = to / now.zoom;
    show({ zoom: to, x: x - (x - now.x) * ratio, y: y - (y - now.y) * ratio }, animate);
  }, [show]);

  useLayoutEffect(() => {
    const element = stage.current!;
    const measure = () => setBox(current => current.width === element.clientWidth && current.height === element.clientHeight ? current : { width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // A new place or picture size keeps the zoom and only pulls the photo back inside.
  useLayoutEffect(() => { show(view.current, false, false); }, [show, size.width, size.height, box.width, box.height, holdsPage]);

  // React's own wheel and touch listeners are passive and cannot keep the page still.
  useEffect(() => {
    const element = stage.current!;
    const onWheel = (event: WheelEvent) => {
      if (latest.current.phone && !latest.current.holdsPage && !event.ctrlKey) return; // the page below the photo scrolls
      event.preventDefault();
      const lines = event.deltaMode === 1 ? 20 : 1;
      zoomAt(view.current.zoom * Math.exp(-Math.max(-100, Math.min(100, event.deltaY * lines)) * (event.ctrlKey ? 0.01 : 0.0025)), event.clientX, event.clientY);
    };
    const onTouch = (event: globalThis.TouchEvent) => { if (event.touches.length > 1 && event.cancelable) event.preventDefault(); };
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('touchstart', onTouch, { passive: false });
    element.addEventListener('touchmove', onTouch, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('touchstart', onTouch);
      element.removeEventListener('touchmove', onTouch);
    };
  }, [zoomAt]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ x: 0, y: 0, time: 0, moved: false, pinched: false, swiping: false });
  const lastTap = useRef({ x: 0, y: 0, time: 0 });

  const settle = () => show(view.current, true);
  const onPointerDown = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.isPrimary) pointers.current.clear(); // a pointer lost without a word must not make every tap a pinch
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) gesture.current = { x: event.clientX, y: event.clientY, time: event.timeStamp, moved: false, pinched: false, swiping: false };
    else Object.assign(gesture.current, { moved: true, pinched: true, swiping: false });
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    if (pointers.current.size > 1) {
      const other = [...pointers.current].find(([id]) => id !== event.pointerId)![1];
      pointers.current.set(event.pointerId, now);
      const spread = (point: { x: number; y: number }) => Math.max(1, Math.hypot(point.x - other.x, point.y - other.y));
      view.current.x += (now.x - before.x) / 2;
      view.current.y += (now.y - before.y) / 2;
      zoomAt(view.current.zoom * spread(now) / spread(before), (now.x + other.x) / 2, (now.y + other.y) / 2);
      return;
    }
    const state = gesture.current;
    const x = now.x - state.x, y = now.y - state.y;
    if (!state.moved) {
      if (Math.hypot(x, y) < DRAG_START) return;
      state.moved = true;
      state.swiping = view.current.zoom === 1 && event.pointerType !== 'mouse' && Math.abs(x) > Math.abs(y);
      if (view.current.zoom > 1 && event.pointerType === 'mouse') stage.current!.setPointerCapture(event.pointerId);
    }
    pointers.current.set(event.pointerId, now);
    if (view.current.zoom > 1) show({ ...view.current, x: view.current.x + now.x - before.x, y: view.current.y + now.y - before.y });
    else if (state.swiping && content.current) {
      // The photo comes along with the finger; at the end of the row it only gives a little.
      const free = x > 0 ? latest.current.onPrevious : latest.current.onNext;
      content.current.style.transition = 'none';
      content.current.style.transform = `translate(${free ? x : x / 5}px, 0)`;
    }
  };
  const onPointerEnd = (event: React.PointerEvent) => {
    if (!pointers.current.delete(event.pointerId) || pointers.current.size) return;
    const state = gesture.current;
    if (state.pinched) { settle(); return; }
    if (state.swiping) {
      settle();
      if (event.type === 'pointercancel') return;
      const x = event.clientX - state.x, quick = Math.abs(x) / Math.max(1, event.timeStamp - state.time) > 0.5;
      if (Math.abs(x) > (quick ? 30 : Math.min(90, latest.current.box.width / 4))) (x > 0 ? latest.current.onPrevious : latest.current.onNext)?.();
      return;
    }
    if (state.moved || event.type === 'pointercancel' || !latest.current.tapToZoom || (event.target as Element).closest('button')) return;
    const { x, y, time } = lastTap.current;
    if (event.timeStamp - time < 300 && Math.hypot(event.clientX - x, event.clientY - y) < 30) {
      lastTap.current.time = 0;
      if (view.current.zoom > 1) show({ zoom: 1, x: 0, y: 0 }, true); else zoomAt(DOUBLE_TAP_ZOOM, event.clientX, event.clientY, true);
    } else lastTap.current = { x: event.clientX, y: event.clientY, time: event.timeStamp };
  };

  const button = 'flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-slate-700 disabled:opacity-40 disabled:hover:bg-transparent';
  const zoomed = percent > 100;
  useEffect(() => { onZoomedChange?.(zoomed); }, [zoomed]);
  const zoomButtons = <>
    {!phone && <button type="button" className={button} disabled={!zoomed} onClick={() => zoomAt(view.current.zoom / STEP, undefined, undefined, true)} aria-label={t.zoomOut} title={t.zoomOut}><ZoomOut size={20} aria-hidden="true" /></button>}
    {!phone && <button type="button" className={button} disabled={percent >= MAX_ZOOM * 100} onClick={() => zoomAt(view.current.zoom * STEP, undefined, undefined, true)} aria-label={t.zoomIn} title={t.zoomIn}><ZoomIn size={20} aria-hidden="true" /></button>}
    {zoomed && <button type="button" onClick={() => show({ zoom: 1, x: 0, y: 0 }, true)} aria-label={t.zoomReset} title={t.zoomReset}
      className="flex h-10 items-center gap-1.5 rounded-full px-3 text-xs font-semibold tabular-nums text-white hover:bg-slate-700"><Maximize size={16} aria-hidden="true" />{percent} %</button>}
  </>;

  return <>
    <div
      ref={stage} data-testid="photo-stage" className={`relative flex select-none items-center justify-center overflow-hidden supports-[overflow:clip]:overflow-clip ${className}`}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd}
      onClickCapture={event => { if (gesture.current.moved) { gesture.current.moved = false; event.stopPropagation(); event.preventDefault(); } }}
    >
      <div ref={content} className={`relative shrink-0 ${contentClassName}`} style={{ width: size.width, height: size.height }} onClick={onContentClick}>
        <img
          ref={imageRef} src={src} alt={alt} draggable={false}
          onLoad={event => { setFailed(false); setLoaded({ src, width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 }); onReady?.(); }}
          onError={() => { setFailed(true); onReady?.(); }}
          className={`h-full w-full object-contain [-webkit-touch-callout:none] ${natural && !waiting ? imageClassName : failed && !waiting ? '' : 'opacity-0'}`}
        />
        {waiting && <img src={standIn} alt="" draggable={false} data-testid="photo-stand-in" className="pointer-events-none absolute inset-0 h-full w-full object-contain"
          onLoad={event => setSmall({ src: standIn!, width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 })} />}
        {natural && children}
      </div>
    </div>
    {tools?.(zoomButtons)}
  </>;
};
