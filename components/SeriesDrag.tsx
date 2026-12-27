import React, { useEffect, useRef, useState } from 'react';
import { FolderOutput, FolderPlus } from 'lucide-react';
import type { Language, Photo } from '../types';
import { nearestSeries, type PhotoSeries } from '../utils/photoSeries';
import { hasThumbnail } from '../utils/thumbnails';
import { translations } from '../utils/translations';
import './SeriesDrag.css';

const START = 6; // pixels the mouse moves before a press becomes a drag
const CLEAR = 40; // the bar can appear right under the pointer; it takes drops once the mouse has moved this far
const EDGE = 70, SPEED = 14; // the page scrolls when the pointer is this close to an edge; pixels per frame
const OFFERED = 12; // series in the bar; those that do not fit in its row are not shown

interface Props {
  enabled: boolean;
  photos: Photo[];
  selection: ReadonlySet<string> | null;
  series: PhotoSeries[];
  language: Language;
  /** Puts the photos in the series, or takes them out of theirs. */
  onDrop: (ids: string[], series: PhotoSeries | null) => void;
  /** Starts a new series with the photos. */
  onNew: (ids: string[]) => void;
  /** Whether dropping on another photo starts a series. Not in an open series, whose photos are together already. */
  pairs: boolean;
  children: React.ReactNode;
}
interface Drag { photo: Photo; ids: string[]; leave: boolean; offered: PhotoSeries[] }

type Target = { series: PhotoSeries | null } | { start: string[] }; // start a new series, together with these photos

const picture = (photo: Photo) => hasThumbnail(photo) ? photo.thumbnailUrl : (photo.restoredUrl || photo.originalUrl);

/**
 * Photos in here can be dragged with the mouse onto a series. Pointer events rather than HTML drag and drop, which is
 * unreliable on buttons. On touch screens nothing changes: press and hold belongs to the browser.
 */
export const SeriesDrag: React.FC<Props> = ({ enabled, photos, selection, series, language, onDrop, onNew, pairs, children }) => {
  const t = translations[language];
  const [drag, setDrag] = useState<Drag | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const place = useRef({ x: 0, y: 0 });
  const latest = useRef({ photos, selection, series, onDrop, onNew, pairs });
  latest.current = { photos, selection, series, onDrop, onNew, pairs };
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => { if (!enabled) stop.current?.(); }, [enabled]);
  const moveGhost = () => {
    if (!ghost.current) return;
    const { x, y } = place.current, overBar = bar.current && y >= bar.current.getBoundingClientRect().top;
    ghost.current.style.transform = `translate(${x + 14}px, ${overBar ? y - 118 : y + 14}px)`; // above the bar's names
  };

  const press = (event: React.PointerEvent) => {
    if (!enabled || event.button !== 0 || event.pointerType !== 'mouse') return;
    const id = (event.target as Element).closest<HTMLElement>('[data-photo]')?.dataset.photo;
    if (!id) return;
    stop.current?.();
    const { clientX: startX, clientY: startY } = event;
    let current: Drag | null = null, over: HTMLElement | null = null, frame = 0;

    const meaning = ({ series, seriesDrop, seriesPlace, photo }: DOMStringMap): Target | null => {
      if (seriesPlace === 'out') return { series: null };
      if (seriesPlace === 'new') return { start: [] };
      if (photo) return latest.current.pairs && !current!.ids.includes(photo) ? { start: [photo] } : null;
      const found = latest.current.series.find(item => item.id === (series ?? seriesDrop));
      return found ? { series: found } : null;
    };
    /** What a drop would do here; nothing in most places. */
    const target = (): Target | null => {
      const element = document.elementFromPoint(place.current.x, place.current.y)?.closest<HTMLElement>('[data-series], [data-series-drop], [data-series-place], [data-photo]') || null;
      const tooSoon = element && bar.current?.contains(element) && Math.hypot(place.current.x - startX, place.current.y - startY) < CLEAR;
      const found = element && !tooSoon ? meaning(element.dataset) : null;
      const next = found ? element : null;
      if (next !== over) { over?.removeAttribute('data-drop-over'); next?.setAttribute('data-drop-over', ''); over = next; }
      return found;
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      const { y } = place.current;
      const top = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0, bottom = bar.current?.getBoundingClientRect().top ?? innerHeight;
      const depth = y < top + EDGE ? Math.max(y - top - EDGE, -EDGE) : y < bottom && y > bottom - EDGE ? y - bottom + EDGE : 0;
      if (depth) window.scrollBy(0, Math.round(depth / EDGE * SPEED));
      target(); // what is under a resting pointer changes when the page scrolls
    };
    const begin = () => {
      const { photos, selection, series } = latest.current;
      const photo = photos.find(item => item.id === id);
      if (!photo) return end();
      const moved = selection?.has(id) ? photos.filter(item => selection.has(item.id)) : [photo];
      current = {
        photo, ids: moved.map(item => item.id), leave: moved.some(item => item.series),
        offered: nearestSeries(photo, series).filter(item => moved.some(other => other.series?.id !== item.id)).slice(0, OFFERED),
      };
      document.documentElement.classList.add('series-dragging');
      setDrag(current);
      frame = requestAnimationFrame(scroll);
    };
    const move = (event: PointerEvent) => {
      if (!(event.buttons & 1)) return end(); // let go outside the window
      place.current = { x: event.clientX, y: event.clientY };
      if (!current && Math.hypot(event.clientX - startX, event.clientY - startY) >= START) begin();
      if (current) { moveGhost(); target(); }
    };
    const release = (event: PointerEvent) => {
      place.current = { x: event.clientX, y: event.clientY };
      const dropped = current, onto = current && target();
      end();
      if (!dropped) return;
      // The press also ends as a click on the photo, which must not open it.
      const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true));
      if (!onto) return;
      if ('series' in onto) latest.current.onDrop(dropped.ids, onto.series);
      else latest.current.onNew([...onto.start, ...dropped.ids]);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !current) return;
      event.preventDefault(); event.stopPropagation(); // the open series stays open
      end();
      // The button is still down; letting go is not a click on the photo either.
      window.addEventListener('pointerup', () => {
        const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, true));
      }, { once: true });
    };
    function end() {
      cancelAnimationFrame(frame);
      over?.removeAttribute('data-drop-over');
      document.documentElement.classList.remove('series-dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      window.removeEventListener('keydown', key, true);
      stop.current = null;
      if (current) setDrag(null);
      current = null;
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    window.addEventListener('keydown', key, true);
    stop.current = end;
  };

  return <>
    {/* The browser would otherwise drag the picture itself. */}
    <div onPointerDown={press} onDragStart={event => { if (enabled) event.preventDefault(); }}>{children}</div>
    {drag && <>
      <div ref={bar} data-series-bar="" aria-hidden="true" className="series-bar">
        <p className="mb-2 text-sm font-semibold">{pairs ? t.seriesDropPair : t.seriesDrop}</p>
        <div className="series-bar-row">
          {drag.leave && <div data-series-place="out" className="series-drop series-drop-out"><FolderOutput size={22} strokeWidth={1.5} /><span>{t.seriesTakeOut}</span></div>}
          <div data-series-place="new" className="series-drop series-drop-out"><FolderPlus size={22} strokeWidth={1.5} /><span>{t.seriesNew}</span></div>
          {drag.offered.map(item => <div key={item.id} data-series-drop={item.id} className="series-drop"><img src={picture(item.cover)} alt="" /><span>{item.name}</span></div>)}
        </div>
      </div>
      <div ref={element => { ghost.current = element; moveGhost(); }} aria-hidden="true" className="series-ghost">
        <img src={picture(drag.photo)} alt="" />
        {drag.ids.length > 1 && <span>{drag.ids.length}</span>}
      </div>
    </>}
  </>;
};
