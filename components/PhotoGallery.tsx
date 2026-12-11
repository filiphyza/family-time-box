import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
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

// Decade of a photo's known year (YYYY, YYYY-MM or YYYY-MM-DD); null when the date is unknown.
const decadeOf = (photo: Photo): number | null => {
  const year = /^(\d{4})/.exec(photo.dateOfPhoto || '')?.[1];
  return year ? Math.floor(Number(year) / 10) * 10 : null;
};

interface PhotoGalleryProps {
  photos: Photo[];
  onPhotoClick: (photo: Photo) => void;
  language: Language;
}

export const PhotoGallery: React.FC<PhotoGalleryProps> = ({ photos, onPhotoClick, language }) => {
  const [visibleCount, setVisibleCount] = useState(BATCH_SIZE);
  const [, setAspectVersion] = useState(0);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const gridId = useId();
  const t = translations[language];
  const shownCount = Math.min(visibleCount, photos.length);
  const hasMore = shownCount < photos.length;
  // The gallery runs oldest first, so each decade opens with a chapter-style heading (Rieky v3).
  const decadeCounts = useMemo(() => {
    const counts = new Map<number | null, number>();
    for (const photo of photos) { const decade = decadeOf(photo); counts.set(decade, (counts.get(decade) ?? 0) + 1); }
    return counts;
  }, [photos]);

  const handleAspect = useCallback((photoId: string, aspect: number) => {
    aspectCache.set(photoId, Math.round(aspect * 1000) / 1000);
    persistAspects();
    setAspectVersion(version => version + 1);
  }, []);

  // Scroll position when the last batch was added. Rows settle as prints load and learn their shape,
  // which can pull the end of the grid into range without any scrolling; only a downward scroll asks
  // for more (when the page shrinks at the bottom the browser moves the scroll up, which is ignored).
  const lastBatchScroll = useRef(0);
  const endInRange = useRef(false);

  useEffect(() => {
    if (!hasMore || !loadMoreRef.current || typeof IntersectionObserver === 'undefined') return;
    const tryLoad = () => {
      if (!endInRange.current) return;
      // A page too short to scroll still fills itself.
      const canScroll = document.documentElement.scrollHeight > window.innerHeight + 1;
      if (canScroll && window.scrollY <= lastBatchScroll.current + 1) return;
      endInRange.current = false;
      lastBatchScroll.current = window.scrollY;
      setVisibleCount(count => Math.min(count + BATCH_SIZE, photos.length));
    };
    // Start the next batch before the reader reaches the end of the current one.
    const observer = new IntersectionObserver(entries => {
      endInRange.current = entries.some(entry => entry.isIntersecting);
      tryLoad();
    }, { rootMargin: '600px 0px' });
    window.addEventListener('scroll', tryLoad, { passive: true });
    observer.observe(loadMoreRef.current);
    return () => { observer.disconnect(); window.removeEventListener('scroll', tryLoad); };
  }, [hasMore, visibleCount, photos.length]);

  return (
    <div className="space-y-8">
      <div id={gridId} className="rk-grid">
        {photos.slice(0, shownCount).map((photo, index, shown) => {
          const decade = decadeOf(photo);
          const opensDecade = index === 0 || decadeOf(shown[index - 1]) !== decade;
          return (
            <React.Fragment key={photo.id}>
              {opensDecade && (
                <h2 className="rk-decade">
                  {decade === null ? <span className="rk-decade-title">{t.undated}</span> : <>
                    <span className="rk-decade-eyebrow">{t.decade}</span>
                    <span className="rk-decade-title">{language === 'sk' ? `${decade}–${decade + 9}` : `${decade}s`}</span>
                  </>}
                  <span className="rk-decade-count">{decadeCounts.get(decade) ?? 0} {t.photosCount}</span>
                </h2>
              )}
              <PhotoCard photo={photo} onClick={onPhotoClick} language={language} aspect={aspectOf(photo)} onAspect={handleAspect} />
            </React.Fragment>
          );
        })}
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
