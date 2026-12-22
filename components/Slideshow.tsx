import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize, Minimize, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Tags, Users, X, MapPin } from 'lucide-react';
import { isUnconfirmedPerson, resolveFaceTag, type PeopleDirectory } from '../utils/personDirectory';
import { hasThumbnail } from '../utils/thumbnails';
import { screenImage } from '../utils/screenImage';
import type { Language, Photo } from '../types';
import { translations } from '../utils/translations';
import { formatPartialDate, markUnconfirmed } from '../utils/partialDates';

/** Seconds each photo stays on screen while playing, unless Settings says otherwise. */
export const DEFAULT_SLIDE_SECONDS = 10;
type RepeatMode = 'off' | 'all' | 'one';
const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };
const IDLE_MS = 3000;
const PEOPLE_KEY = 'ftb-slideshow-people'; // this viewer's choice to show names on the photos
// TV remotes and media keyboards: key names where the browser gives them, Tizen/webOS key codes otherwise.
type MediaAction = 'toggle' | 'play' | 'pause' | 'next' | 'previous' | 'stop';
const MEDIA_KEYS: Record<string, MediaAction> = {
  MediaPlayPause: 'toggle', MediaPlay: 'play', MediaPause: 'pause', MediaStop: 'stop',
  MediaTrackNext: 'next', MediaFastForward: 'next', MediaTrackPrevious: 'previous', MediaRewind: 'previous',
};
const MEDIA_CODES: Record<number, MediaAction> = { 10252: 'toggle', 415: 'play', 19: 'pause', 413: 'stop', 417: 'next', 10233: 'next', 412: 'previous', 10232: 'previous' };
const isBackKey = (event: KeyboardEvent) => event.key === 'Escape' || event.key === 'GoBack' || event.key === 'BrowserBack' || event.keyCode === 10009 || event.keyCode === 461;

const readPeopleChoice = () => { try { return localStorage.getItem(PEOPLE_KEY) === 'on'; } catch { return false; } };

interface SlideshowProps {
  directory: PeopleDirectory;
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
export const Slideshow: React.FC<SlideshowProps> = ({ photos, directory, language, seconds = DEFAULT_SLIDE_SECONDS, onClose }) => {
  const t = translations[language];
  const [order, setOrder] = useState(() => photos.map((_, index) => index));
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const duration = Math.max(1, seconds) * 1000;
  // Each showing of a slide gets a new key, which restarts the progress bar's CSS animation;
  // the bar's animationend is what moves the show on, so nothing re-renders while a photo plays.
  const [slideKey, setSlideKey] = useState(0);
  const [ended, setEnded] = useState(false); // repeat off ran past the last photo
  const [idle, setIdle] = useState(false);
  const [showPeople, setShowPeople] = useState(readPeopleChoice);
  const [fullScreen, setFullScreen] = useState(false);
  const canFullScreen = typeof document !== 'undefined' && document.fullscreenEnabled;
  const playButton = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [printBox, setPrintBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [stageBox, setStageBox] = useState<{ width: number; height: number } | null>(null);
  const total = photos.length;
  const photo = photos[order[position]];

  const go = useCallback((step: -1 | 1) => {
    setPosition(current => (current + step + total) % total); // loops at both ends
    setSlideKey(key => key + 1);
    setEnded(false);
  }, [total]);

  // Shuffle on: the rest of the photos in random order after the current one. Off: back to gallery order, same photo.
  const toggleShuffle = useCallback(() => {
    const currentIndex = order[position];
    const next = shuffle ? photos.map((_, index) => index) : shuffledFrom(total, currentIndex);
    setOrder(next);
    setPosition(next.indexOf(currentIndex));
    setShuffle(!shuffle);
  }, [order, position, shuffle, photos, total]);

  // When a photo's time is up: repeat one stays, repeat all loops, repeat off stops on the last photo.
  const onSlideEnd = useCallback(() => {
    if (repeat === 'one' || total < 2) setSlideKey(key => key + 1);
    else if (repeat === 'off' && position === total - 1) { setPlaying(false); setEnded(true); }
    else go(1);
  }, [repeat, position, total, go]);

  // Photos are shown at screen size (made off the main thread), with the gallery thumbnail standing in
  // until that is ready. The next photo is prepared while this one plays.
  const [screenUrls, setScreenUrls] = useState<Record<string, string>>({});
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const nextPhoto = photos[order[(position + 1) % total]];
  useEffect(() => {
    let active = true;
    for (const item of [photo, nextPhoto]) {
      if (!item) continue;
      const full = item.restoredUrl || item.originalUrl;
      screenImage(full).then(url => {
        if (!active) return;
        // Decode before swapping in, so the swap never shows a half-drawn picture.
        const probe = new Image();
        probe.src = url;
        probe.decode().catch(() => {}).then(() => { if (active) setScreenUrls(urls => urls[item.id] === url ? urls : { ...urls, [item.id]: url }); });
      });
    }
    return () => { active = false; };
  }, [photo, nextPhoto]);
  const source = photo ? (screenUrls[photo.id] || (hasThumbnail(photo) ? photo.thumbnailUrl! : photo.restoredUrl || photo.originalUrl)) : '';

  // Controls step aside while a slideshow plays untouched, and come back on any movement or key.
  const idleTimer = useRef<number>();
  const wake = useCallback(() => {
    setIdle(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => { wake(); return () => window.clearTimeout(idleTimer.current); }, [wake]);

  const togglePeople = useCallback(() => setShowPeople(on => {
    try { localStorage.setItem(PEOPLE_KEY, on ? 'off' : 'on'); } catch { /* storage blocked: the choice lasts for this slideshow */ }
    return !on;
  }), []);

  // Full screen for the whole player; leaving the slideshow leaves full screen too.
  const toggleFullScreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else rootRef.current?.requestFullscreen().catch(() => {});
  }, []);
  useEffect(() => {
    const sync = () => setFullScreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  // Where the print's picture sits inside the stage, so names can be pinned to faces (tags are % of the image).
  const measure = useCallback(() => {
    if (stage.current) {
      const style = getComputedStyle(stage.current);
      const width = stage.current.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = stage.current.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      setStageBox(box => box && box.width === width && box.height === height ? box : { width, height });
    }
    const img = image.current;
    if (!img || !img.naturalWidth) return setPrintBox(null);
    const border = (img.offsetWidth - img.clientWidth) / 2;
    setPrintBox({ left: img.offsetLeft + border, top: img.offsetTop + border, width: img.clientWidth, height: img.clientHeight });
  }, []);
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (stage.current) observer.observe(stage.current);
    return () => observer.disconnect();
  }, [measure, photo?.id]);
  useLayoutEffect(measure, [measure, source, aspects]);

  // Play after the list ran out (repeat off) starts again from the first photo.
  const togglePlay = useCallback(() => {
    if (!playing && ended) { setPosition(0); setSlideKey(key => key + 1); setEnded(false); }
    setPlaying(value => !value);
  }, [playing, ended]);

  // Back (TV remote, Android, browser) closes the slideshow: it has its own history entry.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!history.state?.ftbSlideshow) history.pushState({ ...history.state, ftbSlideshow: true }, '');
    const onPop = () => onCloseRef.current();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const close = useCallback(() => {
    if (history.state?.ftbSlideshow) history.back(); // popstate then closes
    else onClose();
  }, [onClose]);

  // Remote control. On the photo: ← → previous/next, OK play/pause, ↓ or ↑ to the controls.
  // In the controls: ← → move between buttons, OK presses, ↑ or Back returns to the photo.
  const [rowMode, setRowMode] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const enterRow = useCallback(() => { setRowMode(true); playButton.current?.focus(); }, []);
  const leaveRow = useCallback(() => { setRowMode(false); rootRef.current?.focus(); }, []);
  useEffect(() => { if (idle && playing && rowMode) leaveRow(); }, [idle, playing, rowMode, leaveRow]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      wake();
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      const media = MEDIA_KEYS[event.key] || MEDIA_CODES[event.keyCode];
      const onButton = event.target instanceof HTMLButtonElement;
      if (isBackKey(event)) { event.preventDefault(); if (rowMode) leaveRow(); else close(); }
      else if (media) {
        event.preventDefault();
        if (media === 'toggle') togglePlay();
        else if (media === 'play') { if (!playing) togglePlay(); }
        else if (media === 'pause') setPlaying(false);
        else if (media === 'next') go(1);
        else if (media === 'previous') go(-1);
        else close();
      }
      else if (rowMode && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const buttons = [...(row.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[Math.max(0, Math.min(buttons.length - 1, (index < 0 ? 0 : index) + (event.key === 'ArrowRight' ? 1 : -1)))]?.focus();
      }
      else if (rowMode && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); if (event.key === 'ArrowUp') leaveRow(); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); go(1); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); enterRow(); }
      else if (event.key === 'Enter' && !onButton) { event.preventDefault(); togglePlay(); }
      else if ((event.key === ' ' || event.key.toLowerCase() === 'k') && !onButton) { event.preventDefault(); togglePlay(); }
      else if (event.key.toLowerCase() === 's' && plain) { event.preventDefault(); toggleShuffle(); }
      else if (event.key.toLowerCase() === 'r' && plain) { event.preventDefault(); setRepeat(mode => NEXT_REPEAT[mode]); }
      else if (event.key.toLowerCase() === 't' && plain) { event.preventDefault(); togglePeople(); }
      else if (event.key.toLowerCase() === 'f' && plain && canFullScreen) { event.preventDefault(); toggleFullScreen(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, close, toggleShuffle, togglePlay, togglePeople, toggleFullScreen, canFullScreen, wake, rowMode, enterRow, leaveRow, playing]);

  // Keep the screen on while presenting (where the browser allows it).
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock?.request('screen').then(value => { lock = value; }).catch(() => {});
    return () => { lock?.release().catch(() => {}); };
  }, []);

  useEffect(() => { rootRef.current?.focus(); }, []);


  const caption = useMemo(() => {
    if (!photo) return null;
    const date = photo.dateOfPhoto ? markUnconfirmed(formatPartialDate(photo.dateOfPhoto, language), photo.unconfirmed?.date) : '';
    // People named on the photo without a face position are listed under the caption instead.
    const placed = new Set((photo.faceTags || []).map(tag => resolveFaceTag(tag, photo, directory.index).key));
    const unplaced = directory.onPhoto(photo).filter(person => !placed.has(person.key)).map(person => markUnconfirmed(directory.label(person), isUnconfirmedPerson(photo, person)));
    return { facts: [markUnconfirmed(photo.location?.trim() || '', photo.unconfirmed?.location), date].filter(Boolean) as string[], description: photo.description?.trim(), unplaced };
  }, [photo, language, directory]);

  if (!photo) return null;
  const hidden = idle && playing;
  // The print fills the stage at the photo's shape, whichever image (thumbnail or screen copy) is in it.
  const aspect = aspects[photo.id];
  const MAT = 12; // 6px border each side
  const printSize = aspect && stageBox ? (() => {
    const width = Math.min(stageBox.width - MAT, (stageBox.height - MAT) * aspect);
    return { width: Math.max(0, Math.round(width)) + MAT, height: Math.max(0, Math.round(width / aspect)) + MAT };
  })() : undefined;
  const onImageLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    // Each image that arrives (thumbnail, then the screen copy) refines the print's shape.
    const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0;
    if (ratio && Math.abs((aspects[photo.id] || 0) - ratio) > 0.0005) setAspects(map => ({ ...map, [photo.id]: ratio }));
    setLoadedId(photo.id);
    measure();
  };
  const control = 'inline-flex h-11 w-11 items-center justify-center rounded-full text-on-plate/80 transition-colors hover:text-on-plate disabled:opacity-40';

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label={t.slideshow} tabIndex={-1} onPointerMove={wake} onPointerDown={wake}
      className={`rk-plate fixed inset-0 outline-none z-50 flex flex-col bg-plate text-on-plate ${hidden ? 'cursor-none' : ''}`}>
      <button type="button" onClick={close} aria-label={t.closeSlideshow} title={t.closeSlideshow}
        className={`absolute right-4 top-4 z-10 ${control} transition-opacity duration-500 ${hidden ? 'pointer-events-none opacity-0' : 'opacity-100'}`}>
        <X size={22} strokeWidth={1.75} aria-hidden="true" />
      </button>

      <span aria-label={t.photoPosition} className={`absolute left-5 top-6 z-10 text-xs tabular-nums tracking-[.06em] text-on-plate/70 transition-opacity duration-500 ${hidden ? 'opacity-0' : 'opacity-100'}`}>{position + 1} / {total}</span>

      {/* The print, cross-fading from slide to slide */}
      <div ref={stage} className="relative flex min-h-0 flex-1 items-center justify-center px-4 pt-14 sm:px-10">
        <img ref={image} key={photo.id} src={source} alt={photo.description || ''} onLoad={onImageLoad} decoding="async"
          style={printSize}
          className="max-h-full max-w-full animate-[rk-fade_.6s_ease-out] border-[6px] border-on-plate/90 object-contain shadow-[0_12px_40px_rgba(0,0,0,.5)]" />
        {/* People: each tagged name pinned below its face */}
        {showPeople && printBox && (photo.faceTags || []).length > 0 && (
          <ul aria-label={t.peopleInPhoto} className="pointer-events-none absolute m-0 list-none p-0" style={printBox}>
            {photo.faceTags.map(tag => (
              <li key={tag.id} className="absolute flex -translate-x-1/2 flex-col items-center animate-[rk-fade_.3s_ease-out]" style={{ left: `${tag.x}%`, top: `${tag.y}%` }}>
                <span aria-hidden="true" className="h-2.5 w-2.5 -translate-y-1/2 rounded-full border-2 border-on-plate bg-plate/40 shadow-[0_0_0_1px_rgba(0,0,0,.35)]" />
                <span className="mt-1 whitespace-nowrap rounded-[3px] bg-plate/85 px-2 py-0.5 font-ui text-[13px] font-semibold text-on-plate shadow-[0_2px_8px_rgba(0,0,0,.4)]">{markUnconfirmed(directory.tagLabel(tag, photo), isUnconfirmedPerson(photo, resolveFaceTag(tag, photo, directory.index)))}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Caption: when and where, then the memory */}
      {/* Read from across the room: about 1.7× the gallery's sizes from tablet width up, a bit smaller on phones. */}
      <div className="mx-auto w-full max-w-6xl shrink-0 px-6 pt-5 text-center sm:pt-7" aria-live="polite">
        {caption!.facts.length > 0 && (
          <p className="flex items-center justify-center gap-2 font-display text-[18px] leading-tight tracking-[.03em] text-on-plate/75 sm:gap-2.5 sm:text-[26px]">
            {photo.location && <MapPin strokeWidth={1.5} className="h-4 w-4 shrink-0 sm:h-6 sm:w-6" aria-hidden="true" />}{caption!.facts.join(' · ')}
          </p>
        )}
        {caption!.description && <p className="mt-1 line-clamp-2 font-display text-[21px] italic leading-snug text-on-plate/90 sm:mt-1.5 sm:text-[31px] sm:leading-[1.25]">{caption!.description}</p>}
        {showPeople && caption!.unplaced.length > 0 && (
          <p className="mt-1.5 flex items-center justify-center gap-2 font-ui text-[13px] text-on-plate/75">
            <Users size={14} strokeWidth={1.5} aria-hidden="true" /><span>{caption!.unplaced.join(' · ')}</span>
          </p>
        )}
      </div>

      {/* Player bar: people and full screen on the outside, the transport in the middle, then the time on this photo as a progress bar */}
      <div className={`mx-auto w-full max-w-xl shrink-0 px-4 sm:px-6 pb-[max(20px,env(safe-area-inset-bottom))] pt-4 transition-opacity duration-500 ${hidden ? 'pointer-events-none opacity-0' : 'opacity-100'}`}>
        <div ref={row} className="flex items-center justify-center gap-1 sm:gap-4">
          <button type="button" onClick={togglePeople} aria-pressed={showPeople} aria-label={showPeople ? t.hidePeople : t.showPeople} title={showPeople ? t.hidePeople : t.showPeople}
            className={`${control} relative ${showPeople ? '!text-oxblood' : ''}`}>
            <Tags size={20} strokeWidth={1.75} aria-hidden="true" />
            {showPeople && <span aria-hidden="true" className="absolute bottom-0.5 h-1 w-1 rounded-full bg-oxblood" />}
          </button>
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
          {canFullScreen && (
            <button type="button" onClick={toggleFullScreen} aria-pressed={fullScreen} aria-label={fullScreen ? t.exitFullScreen : t.fullScreen} title={fullScreen ? t.exitFullScreen : t.fullScreen} className={control}>
              {fullScreen ? <Minimize size={20} strokeWidth={1.75} aria-hidden="true" /> : <Maximize size={20} strokeWidth={1.75} aria-hidden="true" />}
            </button>
          )}
        </div>
        <div className="mt-3 flex items-center">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-on-plate/20" role="progressbar" aria-label={t.slideProgress}>
            {/* Runs only while playing and once the photo is on screen; its end moves the show on. */}
            <div key={`${photo.id}-${slideKey}`} onAnimationEnd={onSlideEnd}
              className={`rk-slide-progress h-full rounded-full bg-on-plate/85 ${ended ? 'rk-slide-progress-done' : ''}`}
              style={{ '--slide-ms': `${duration}ms`, animationPlayState: playing && loadedId === photo.id ? 'running' : 'paused' } as React.CSSProperties} />
          </div>
        </div>
      </div>
    </div>
  );
};
