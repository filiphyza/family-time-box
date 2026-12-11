import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, X, MapPin } from 'lucide-react';
import type { Language, Photo } from '../types';
import { translations } from '../utils/translations';
import { formatPartialDate } from '../utils/partialDates';

/** Seconds each photo stays on screen while playing, unless Settings says otherwise. */
export const DEFAULT_SLIDE_SECONDS = 10;
const TICK_MS = 100;
type RepeatMode = 'off' | 'all' | 'one';
const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };
// m:ss; elapsed rounds down and the countdown rounds up, so the two always add up to the photo's time.
const clock = (ms: number, round: (value: number) => number) => { const seconds = Math.max(0, round(ms / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; };
const IDLE_MS = 3000;

interface SlideshowProps {
  photos: Photo[]; // the gallery's filtered photos, in gallery order
  language: Language;
  seconds?: number; // time on each photo (Settings › Slideshow)
  onClose: () => void;
}

// Fisher–Yates on everything but the current photo, which stays first so shuffling never jumps away.
const shuffledFrom = (length: number, first: number) => {
  const rest = Array.from({ length }, (_, index) => index).filter(index => index !== first);
  for (let index = rest.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    [rest[index], rest[swap]] = [rest[swap], rest[index]];
  }
  return [first, ...rest];
};

/** Full-screen presentation of the filtered gallery: auto-advance, pause, back, forward, shuffle (Rieky Plate). */
export const Slideshow: React.FC<SlideshowProps> = ({ photos, language, seconds = DEFAULT_SLIDE_SECONDS, onClose }) => {
  const t = translations[language];
  const [order, setOrder] = useState(() => photos.map((_, index) => index));
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const duration = Math.max(1, seconds) * 1000;
  const [elapsed, setElapsed] = useState(0);
  const [idle, setIdle] = useState(false);
  const playButton = useRef<HTMLButtonElement>(null);
  const total = photos.length;
  const photo = photos[order[position]];

  const go = useCallback((step: -1 | 1) => {
    setPosition(current => (current + step + total) % total); // loops at both ends
    setElapsed(0);
  }, [total]);

  // Shuffle on: the rest of the photos in random order after the current one. Off: back to gallery order, same photo.
  const toggleShuffle = useCallback(() => {
    const currentIndex = order[position];
    const next = shuffle ? photos.map((_, index) => index) : shuffledFrom(total, currentIndex);
    setOrder(next);
    setPosition(next.indexOf(currentIndex));
    setShuffle(!shuffle);
  }, [order, position, shuffle, photos, total]);

  // Auto-advance: the timer counts only while playing, so a pause keeps the slide's progress.
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setElapsed(value => value + TICK_MS), TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing]);
  // When a photo's time is up: repeat one stays, repeat all loops, repeat off stops on the last photo.
  useEffect(() => {
    if (elapsed < duration) return;
    if (repeat === 'one' || total < 2) setElapsed(0);
    else if (repeat === 'off' && position === total - 1) { setPlaying(false); setElapsed(duration); }
    else go(1);
  }, [elapsed, duration, repeat, position, total, go]);

  // Warm the next photo so the cross-fade never waits on the network.
  const nextPhoto = photos[order[(position + 1) % total]];
  useEffect(() => {
    if (!nextPhoto) return;
    const image = new Image();
    image.src = nextPhoto.restoredUrl || nextPhoto.originalUrl;
  }, [nextPhoto]);

  // Controls step aside while a slideshow plays untouched, and come back on any movement or key.
  const idleTimer = useRef<number>();
  const wake = useCallback(() => {
    setIdle(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => { wake(); return () => window.clearTimeout(idleTimer.current); }, [wake]);

  // Play after the list ran out (repeat off) starts again from the first photo.
  const togglePlay = useCallback(() => {
    if (!playing && repeat === 'off' && position === total - 1 && elapsed >= duration) { setPosition(0); setElapsed(0); }
    setPlaying(value => !value);
  }, [playing, repeat, position, total, elapsed, duration]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      wake();
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); go(1); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1); }
      else if ((event.key === ' ' || event.key.toLowerCase() === 'k') && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); togglePlay(); }
      else if (event.key.toLowerCase() === 's' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); toggleShuffle(); }
      else if (event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); setRepeat(mode => NEXT_REPEAT[mode]); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose, toggleShuffle, togglePlay, wake]);

  // Keep the screen on while presenting (where the browser allows it).
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock?.request('screen').then(value => { lock = value; }).catch(() => {});
    return () => { lock?.release().catch(() => {}); };
  }, []);

  useEffect(() => { playButton.current?.focus(); }, []);


  const caption = useMemo(() => {
    if (!photo) return null;
    const date = photo.dateOfPhoto ? formatPartialDate(photo.dateOfPhoto, language) : '';
    return { facts: [date, photo.location?.trim()].filter(Boolean) as string[], description: photo.description?.trim() };
  }, [photo, language]);

  if (!photo) return null;
  const hidden = idle && playing;
  const control = 'inline-flex h-11 w-11 items-center justify-center rounded-full text-on-plate/80 transition-colors hover:text-on-plate disabled:opacity-40';

  return (
    <div role="dialog" aria-modal="true" aria-label={t.slideshow} onPointerMove={wake} onPointerDown={wake}
      className={`rk-plate fixed inset-0 z-50 flex flex-col bg-plate text-on-plate ${hidden ? 'cursor-none' : ''}`}>
      <button type="button" onClick={onClose} aria-label={t.closeSlideshow} title={t.closeSlideshow}
        className={`absolute right-4 top-4 z-10 ${control} transition-opacity duration-500 ${hidden ? 'pointer-events-none opacity-0' : 'opacity-100'}`}>
        <X size={22} strokeWidth={1.75} aria-hidden="true" />
      </button>

      <span aria-label={t.photoPosition} className={`absolute left-5 top-6 z-10 text-xs tabular-nums tracking-[.06em] text-on-plate/70 transition-opacity duration-500 ${hidden ? 'opacity-0' : 'opacity-100'}`}>{position + 1} / {total}</span>

      {/* The print, cross-fading from slide to slide */}
      <div className="flex min-h-0 flex-1 items-center justify-center px-4 pt-14 sm:px-10">
        <img key={photo.id} src={photo.restoredUrl || photo.originalUrl} alt={photo.description || ''}
          className="max-h-full max-w-full animate-[rk-fade_.6s_ease-out] border-[6px] border-on-plate/90 object-contain shadow-[0_12px_40px_rgba(0,0,0,.5)]" />
      </div>

      {/* Caption: when and where, then the memory */}
      <div className="mx-auto w-full max-w-2xl shrink-0 px-6 pt-5 text-center" aria-live="polite">
        {caption!.facts.length > 0 && (
          <p className="flex items-center justify-center gap-2 font-display text-[15px] tracking-[.03em] text-on-plate/75">
            {photo.location && <MapPin size={14} strokeWidth={1.5} aria-hidden="true" />}{caption!.facts.join(' · ')}
          </p>
        )}
        {caption!.description && <p className="mt-1 line-clamp-2 font-display text-lg italic leading-snug text-on-plate/90">{caption!.description}</p>}
      </div>

      {/* Player bar: controls, then time on this photo (elapsed, bar, countdown) */}
      <div className={`mx-auto w-full max-w-xl shrink-0 px-6 pb-[max(20px,env(safe-area-inset-bottom))] pt-4 transition-opacity duration-500 ${hidden ? 'pointer-events-none opacity-0' : 'opacity-100'}`}>
        <div className="flex items-center justify-center gap-4">
          <button type="button" onClick={toggleShuffle} aria-pressed={shuffle} aria-label={t.shuffle} title={t.shuffle}
            className={`${control} relative ${shuffle ? '!text-oxblood' : ''}`}>
            <Shuffle size={20} strokeWidth={1.75} aria-hidden="true" />
            {shuffle && <span aria-hidden="true" className="absolute bottom-0.5 h-1 w-1 rounded-full bg-oxblood" />}
          </button>
          <button type="button" onClick={() => go(-1)} disabled={total < 2} aria-label={t.previousPhoto} title={t.previousPhoto} className={control}>
            <SkipBack size={22} strokeWidth={1.75} fill="currentColor" aria-hidden="true" />
          </button>
          <button ref={playButton} type="button" onClick={togglePlay} aria-label={playing ? t.pause : t.play} title={playing ? t.pause : t.play}
            className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-on-plate text-plate transition-colors hover:bg-on-plate/85">
            {playing ? <Pause size={24} fill="currentColor" aria-hidden="true" /> : <Play size={24} fill="currentColor" className="translate-x-[1px]" aria-hidden="true" />}
          </button>
          <button type="button" onClick={() => go(1)} disabled={total < 2} aria-label={t.nextPhoto} title={t.nextPhoto} className={control}>
            <SkipForward size={22} strokeWidth={1.75} fill="currentColor" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setRepeat(mode => NEXT_REPEAT[mode])} aria-pressed={repeat !== 'off'}
            aria-label={repeat === 'one' ? t.repeatOne : repeat === 'all' ? t.repeatAll : t.repeat} title={repeat === 'one' ? t.repeatOne : repeat === 'all' ? t.repeatAll : t.repeat}
            className={`${control} relative ${repeat !== 'off' ? '!text-oxblood' : ''}`}>
            {repeat === 'one' ? <Repeat1 size={20} strokeWidth={1.75} aria-hidden="true" /> : <Repeat size={20} strokeWidth={1.75} aria-hidden="true" />}
            {repeat !== 'off' && <span aria-hidden="true" className="absolute bottom-0.5 h-1 w-1 rounded-full bg-oxblood" />}
          </button>
        </div>
        <div className="mt-2 flex items-center gap-3 text-xs tabular-nums text-on-plate/70">
          <span className="w-10 text-right">{clock(Math.min(elapsed, duration), Math.floor)}</span>
          <div className="h-1 flex-1 rounded-full bg-on-plate/20" role="progressbar" aria-label={t.slideProgress} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(100, elapsed / duration * 100))}>
            <div className="h-full rounded-full bg-on-plate/85 transition-[width] duration-100 ease-linear" style={{ width: `${Math.min(100, elapsed / duration * 100)}%` }} />
          </div>
          <span className="w-10" aria-label={t.slideRemaining}>-{clock(duration - Math.min(elapsed, duration), Math.ceil)}</span>
        </div>
      </div>
    </div>
  );
};
