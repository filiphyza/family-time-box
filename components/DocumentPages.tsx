import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeftRight, ChevronDown, ChevronUp, Download, Loader2, Maximize, MoveHorizontal, RectangleVertical, ZoomIn, ZoomOut } from 'lucide-react';
import type { DocumentPage, Language } from '../types';
import { documentTranslations } from '../utils/documentTranslations';
import { translations } from '../utils/translations';
import { modalDialogOpen } from '../hooks/useOverlay';
import { PHONE_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { usePageZoom } from '../hooks/usePageZoom';
import { useSwipe } from '../hooks/useSwipe';
import { DownloadLink } from './DownloadLink';
import './Documents.css';

interface DocumentPagesProps {
  pages: DocumentPage[];
  activeId: string;
  onActiveChange: (pageId: string) => void;
  language: Language;
  showRail?: boolean; // thumbnails beside the page; the editor has its own page list
  restoringIds?: ReadonlySet<string>;
  description?: string;
  onPrevious?: () => void; // a swipe sideways goes to the document before or after
  onNext?: () => void;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The pages of one document. Pages run downwards (scroll, swipe, ↑ ↓, Page Up/Down, thumbnails),
 * while ← →, a swipe sideways and the arrows at the window's sides move between documents.
 * A zoomed page is scrolled in every direction instead.
 */
export const DocumentPages: React.FC<DocumentPagesProps> = ({ pages, activeId, onActiveChange, language, showRail = false, restoringIds, description, onPrevious, onNext }) => {
  const d = documentTranslations[language];
  const t = translations[language];
  const phone = useMediaQuery(PHONE_QUERY);
  const [fitWidth, setFitWidth] = useState(false);
  const [originals, setOriginals] = useState<ReadonlySet<string>>(new Set()); // restored pages shown as scanned
  const scroller = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const index = Math.max(0, pages.findIndex(page => page.id === activeId));
  const page = pages[index];
  // The page last reached, by scrolling or by request: only a request from outside scrolls the view.
  const reached = useRef(page.id);
  const movingUntil = useRef(0); // while a requested scroll runs, the pages it passes are not "reached"
  const zoom = usePageZoom(scroller, () => { movingUntil.current = 0; });
  const swipe = useSwipe(zoom.zoomed ? undefined : onPrevious, zoom.zoomed ? undefined : onNext);
  // Every page gets its unzoomed width, which --doc-zoom multiplies. Pages are no larger than their scan.
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState<Record<string, { width: number; height: number }>>({}); // by image address
  // A page that is restored again later starts with the new version.
  useEffect(() => setOriginals(current => {
    const kept = [...current].filter(id => pages.some(item => item.id === id && item.restoredUrl));
    return kept.length === current.size ? current : new Set(kept);
  }), [pages]);
  const imageOf = (item: DocumentPage) => item.restoredUrl && !originals.has(item.id) ? item.restoredUrl : item.originalUrl;

  const scrollTo = useCallback((id: string, smooth: boolean) => {
    const target = scroller.current?.querySelector<HTMLElement>(`[data-page="${id}"]`);
    if (!target) return;
    movingUntil.current = performance.now() + (smooth ? 700 : 100);
    scroller.current!.scrollTo({ top: target.offsetTop, behavior: smooth ? 'smooth' : 'instant' });
  }, []);

  useEffect(() => {
    if (reached.current === page.id) return;
    reached.current = page.id;
    scrollTo(page.id, !reducedMotion());
  }, [page.id, scrollTo]);

  useLayoutEffect(() => {
    const element = scroller.current!;
    // The height with the sideways scrollbar, which only a zoomed page has.
    const measure = () => setBox(current => current.width === element.clientWidth && current.height === element.offsetHeight ? current : { width: element.clientWidth, height: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Changing the size or the order keeps the same page in view.
  const order = pages.map(item => item.id).join();
  useLayoutEffect(() => { scrollTo(reached.current, false); }, [fitWidth, order, box, scrollTo]);
  const widthOf = (item: DocumentPage) => {
    const size = natural[imageOf(item)];
    const width = Math.max(0, box.width - 32); // the paddings of .doc-page
    if (fitWidth) return Math.min(width, 1200);
    return Math.min(width, Math.max(0, box.height - 92) * (size ? size.width / size.height : item.aspect), size?.width ?? Infinity);
  };

  useEffect(() => {
    const current = rail.current?.querySelector<HTMLElement>('[aria-current]');
    if (current) rail.current!.scrollTo({ top: current.offsetTop - rail.current!.clientHeight / 2 + current.clientHeight / 2, behavior: reducedMotion() ? 'instant' : 'smooth' });
  }, [page.id]);

  const syncReached = () => {
    const element = scroller.current!;
    if (performance.now() < movingUntil.current) return;
    const figures = [...element.querySelectorAll<HTMLElement>('[data-page]')];
    // The page in the middle of the view; with pages filling the width, the one being read near the top.
    const line = element.scrollTop + element.clientHeight * (fitWidth && !zoom.zoomed ? 0.25 : 0.5);
    const atEnd = element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
    const current = (!atEnd && figures.find(figure => figure.offsetTop + figure.offsetHeight > line)) || figures[figures.length - 1];
    const id = current?.dataset.page;
    if (id && id !== reached.current) { reached.current = id; onActiveChange(id); }
  };
  // Touching the wheel or the screen takes over from a scroll that was requested.
  const takeOver = () => { movingUntil.current = 0; };

  const go = (step: -1 | 1) => { const next = pages[index + step]; if (next) onActiveChange(next.id); };
  const goRef = useRef(go);
  goRef.current = go;
  const scrolls = fitWidth || zoom.zoomed;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || modalDialogOpen()) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="slider"], [role="spinbutton"]')) return;
      const paging = event.key === 'PageDown' ? 1 : event.key === 'PageUp' ? -1 : 0;
      const arrow = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!paging && !arrow) return;
      event.preventDefault();
      // A zoomed page, or one filling the width, is taller than the view: the arrows scroll it like any text.
      if (arrow && scrolls) scroller.current?.scrollBy({ top: arrow * 80, behavior: 'instant' });
      else goRef.current((paging || arrow) as -1 | 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [scrolls]);

  const control = 'flex h-10 w-10 items-center justify-center rounded-full text-ink transition-colors hover:bg-vellum-deep disabled:opacity-40 disabled:hover:bg-transparent';
  const showsOriginal = originals.has(page.id);
  return (
    <div className="flex h-full min-h-0 w-full min-w-0 gap-3">
      <div className="relative min-w-0 flex-1">
        <div ref={scroller} {...swipe} onScroll={syncReached} onWheel={takeOver} onTouchMove={takeOver}
          {...zoom.handlers} onPointerDown={event => { takeOver(); zoom.handlers.onPointerDown(event); }} style={{ '--doc-height': box.height ? `${box.height}px` : undefined } as React.CSSProperties}
          className={`doc-scroll ${fitWidth ? 'is-width' : 'is-page'}`}>
          {pages.map((item, position) => (
            <figure key={item.id} data-page={item.id} className="doc-page" aria-label={`${d.page} ${position + 1}`}>
              <img src={imageOf(item)} loading={Math.abs(position - index) < 2 ? 'eager' : 'lazy'} decoding="async" draggable={false}
                onLoad={event => { const { naturalWidth: width, naturalHeight: height } = event.currentTarget, address = imageOf(item); if (width && height) setNatural(current => current[address] ? current : { ...current, [address]: { width, height } }); }}
                style={{ aspectRatio: `auto ${item.aspect}`, width: `calc(${widthOf(item)}px * var(--doc-zoom, 1))` }} alt={`${d.page} ${position + 1}${description ? `: ${description}` : ''}`} />
            </figure>
          ))}
        </div>

        {(page.restoredUrl || restoringIds?.has(page.id)) && (
          <p role="status" className="pointer-events-none absolute left-4 top-4 flex items-center gap-2 rounded border border-hairline bg-paper px-2.5 py-1 text-xs font-semibold text-ink">
            {restoringIds?.has(page.id) ? <><Loader2 size={14} className="animate-spin" aria-hidden="true" />{d.restore}…</> : showsOriginal ? d.original : d.restored}
          </p>
        )}

        <div role="group" aria-label={d.pageControls} className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-full border border-hairline bg-paper p-1 shadow-float">
          {pages.length > 1 && <>
            <button type="button" className={control} disabled={index === 0} onClick={() => go(-1)} aria-label={d.previousPage} title={`${d.previousPage} (↑)`}><ChevronUp size={20} aria-hidden="true" /></button>
            <span aria-label={d.pagePosition} aria-live="polite" aria-atomic="true" className="min-w-[4.5rem] text-center text-sm font-semibold tabular-nums text-ink">{index + 1} / {pages.length}</span>
            <button type="button" className={control} disabled={index === pages.length - 1} onClick={() => go(1)} aria-label={d.nextPage} title={`${d.nextPage} (↓)`}><ChevronDown size={20} aria-hidden="true" /></button>
            <span aria-hidden="true" className="mx-1 h-6 w-px bg-hairline" />
          </>}
          {!phone && <>
            <button type="button" className={control} disabled={!zoom.zoomed} onClick={zoom.zoomOut} aria-label={t.zoomOut} title={t.zoomOut}><ZoomOut size={18} aria-hidden="true" /></button>
            <button type="button" className={control} disabled={zoom.most} onClick={zoom.zoomIn} aria-label={t.zoomIn} title={`${t.zoomIn} (${d.zoomWheel})`}><ZoomIn size={18} aria-hidden="true" /></button>
          </>}
          {/* While zoomed, going back takes the place of the reading size: a phone has no room for both. */}
          {zoom.zoomed ? <button type="button" className={phone ? control : `${control.replace('w-10', 'gap-1.5 px-3')} text-xs font-semibold tabular-nums`} onClick={zoom.reset} aria-label={d.zoomReset} title={d.zoomReset}><Maximize size={18} aria-hidden="true" />{!phone && `${zoom.percent} %`}</button>
          : <button type="button" className={control} onClick={() => setFitWidth(!fitWidth)} aria-label={fitWidth ? d.fitPage : d.fitWidth} title={fitWidth ? d.fitPage : d.fitWidth}>
            {fitWidth ? <RectangleVertical size={18} aria-hidden="true" /> : <MoveHorizontal size={18} aria-hidden="true" />}
          </button>}
          {page.restoredUrl && <button type="button" className={control} aria-pressed={showsOriginal} aria-label={d.toggleOriginal} title={d.toggleOriginal}
            onClick={() => setOriginals(current => { const next = new Set(current); if (!next.delete(page.id)) next.add(page.id); return next; })}>
            <ArrowLeftRight size={18} aria-hidden="true" />
          </button>}
          <DownloadLink href={imageOf(page)} name={`family-time-box-${page.id}`} className={control} aria-label={d.download} title={d.download}><Download size={18} aria-hidden="true" /></DownloadLink>
        </div>
      </div>

      {showRail && pages.length > 1 && (
        <nav ref={rail as React.RefObject<HTMLElement & HTMLDivElement>} aria-label={d.pages} className="relative hidden w-[84px] shrink-0 flex-col gap-3 overflow-y-auto p-1.5 md:flex">
          {pages.map((item, position) => (
            <button key={item.id} type="button" onClick={() => onActiveChange(item.id)} aria-current={item.id === page.id ? 'page' : undefined} aria-label={`${d.goToPage} ${position + 1}`}
              className={`shrink-0 text-center text-xs tabular-nums ${item.id === page.id ? 'font-semibold text-ink' : 'text-ink-soft hover:text-ink'}`}>
              <img src={item.thumbnailUrl} alt="" loading="lazy" style={{ aspectRatio: item.aspect }} className={`mb-1 block w-full object-contain outline outline-2 outline-offset-2 ${item.id === page.id ? 'outline-oxblood' : 'outline-transparent'}`} />
              {position + 1}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
};
