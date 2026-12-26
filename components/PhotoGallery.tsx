import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Photo, Language } from '../types';
import { translations } from '../utils/translations';
import { PhotoCard } from './PhotoCard';
import './PhotoGrid.css';

const BATCH_SIZE = 24;
const ASPECT_STORAGE_KEY = 'ftb-photo-aspects';

// Width / height per photo, remembered so justified rows don't jump on the next visit.
const aspectCache: Map<string, number> = (() => {
  try {
    const stored = JSON.parse(localStorage.getItem(ASPECT_STORAGE_KEY) || '{}');
    return new Map(Object.entries(stored).filter(([, value]) => typeof value === 'number' && value > 0) as [string, number][]);
  } catch {
    return new Map();
  }
})();
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const persistAspects = () => {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try { localStorage.setItem(ASPECT_STORAGE_KEY, JSON.stringify(Object.fromEntries(aspectCache))); } catch { /* storage full or blocked */ }
  }, 500);
};
const aspectOf = (photo: Photo) => {
  const known = aspectCache.get(photo.id) ?? photo.similarityIndex?.descriptor?.aspect;
  return known && Number.isFinite(known) && known > 0 ? Math.min(Math.max(known, 0.4), 3) : 4 / 3;
};

interface PhotoGalleryProps {
  photos: Photo[];
  onPhotoClick: (photo: Photo) => void;
  language: Language;
  peopleLabels: (photo: Photo) => string[];
  showPlaces: boolean;
  /** Given while photos are being selected: a click then selects instead of opening. */
  selection?: ReadonlySet<string>;
  onSelect: (ids: string[], selected: boolean) => void;
}

export const PhotoGallery: React.FC<PhotoGalleryProps> = ({ photos, onPhotoClick, language, peopleLabels, showPlaces, selection, onSelect }) => {
  const [visibleCount, setVisibleCount] = useState(BATCH_SIZE);
  const [, setAspectVersion] = useState(0);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const gridId = useId();
  const t = translations[language];
  const shownCount = Math.min(visibleCount, photos.length);
  const hasMore = shownCount < photos.length;

  // Shift + click takes everything between the last clicked photo and this one.
  const lastClicked = useRef<string | null>(null);
  const handleClick = (photo: Photo, event: React.MouseEvent) => {
    if (!selection) return onPhotoClick(photo);
    const from = event.shiftKey ? photos.findIndex(item => item.id === lastClicked.current) : -1;
    const to = photos.indexOf(photo);
    if (from < 0) onSelect([photo.id], !selection.has(photo.id));
    else onSelect(photos.slice(Math.min(from, to), Math.max(from, to) + 1).map(item => item.id), true);
    lastClicked.current = photo.id;
  };

  const handleAspect = useCallback((photoId: string, aspect: number) => {
    aspectCache.set(photoId, Math.round(aspect * 1000) / 1000);
    persistAspects();
    setAspectVersion(version => version + 1);
  }, []);

  // Scroll position when the last batch was added. Rows settle as prints load and learn their shape,
  // which can pull the end of the grid into range without any scrolling; below the screen only a
  // downward scroll asks for more (when the page shrinks at the bottom the browser moves the scroll
  // up, which is ignored). An end that is on the screen always does, so a large screen is filled.
  const lastBatchScroll = useRef(0);
  const endInRange = useRef(false);

  useEffect(() => {
    if (!hasMore || !loadMoreRef.current || typeof IntersectionObserver === 'undefined') return;
    let requested = false; // one batch per run of this effect; the new count starts the next run
    const loadBatch = () => {
      if (requested) return;
      requested = true;
      endInRange.current = false;
      lastBatchScroll.current = window.scrollY;
      setVisibleCount(count => Math.min(count + BATCH_SIZE, photos.length));
    };
    const tryLoad = () => {
      if (endInRange.current && window.scrollY > lastBatchScroll.current + 1) loadBatch();
    };
    // Start the next batch before the reader reaches the end of the current one.
    const observer = new IntersectionObserver(entries => {
      endInRange.current = entries.some(entry => entry.isIntersecting);
      tryLoad();
    }, { rootMargin: '600px 0px' });
    // Fill the screen: also reacts when rows settle shorter or the window grows.
    const fillObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadBatch();
    });
    window.addEventListener('scroll', tryLoad, { passive: true });
    observer.observe(loadMoreRef.current);
    fillObserver.observe(loadMoreRef.current);
    return () => { observer.disconnect(); fillObserver.disconnect(); window.removeEventListener('scroll', tryLoad); };
  }, [hasMore, visibleCount, photos.length]);

  return (
    <div className="space-y-8">
      <div id={gridId} className="rk-grid">
        {photos.slice(0, shownCount).map(photo => (
          <PhotoCard key={photo.id} photo={photo} onClick={handleClick} selected={selection?.has(photo.id)} language={language} people={peopleLabels(photo)} showPlace={showPlaces} aspect={aspectOf(photo)} onAspect={handleAspect} />
        ))}
      </div>
      <div ref={loadMoreRef} className="flex flex-col items-center gap-3 py-4">
        <p aria-live="polite" aria-label={t.galleryProgress} className="text-xs font-semibold uppercase tracking-[0.06em] text-ink-soft">
          {t.galleryProgress}: {shownCount} / {photos.length}
        </p>
        {hasMore && (
          <button
            type="button"
            aria-controls={gridId}
            onClick={() => setVisibleCount(count => Math.min(count + BATCH_SIZE, photos.length))}
            className="rounded border border-edge bg-paper px-4 py-2 text-sm font-semibold text-ink hover:bg-vellum"
          >
            {t.galleryLoadMore}
          </button>
        )}
      </div>
    </div>
  );
};
