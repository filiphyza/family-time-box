import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Language, Photo } from '../types';
import { usePageScrollLock } from '../hooks/useOverlay';
import { editSeries, notInSeries, putInSeries, seriesDates, type PhotoSeries } from '../utils/photoSeries';
import { hasThumbnail } from '../utils/thumbnails';
import { translations } from '../utils/translations';

type Change = (photo: Photo) => Photo;
/** Saves one photo after another; resolves to the ids that could not be saved. */
export type SaveSeries = (ids: string[], change: Change, onProgress: (done: number) => void) => Promise<string[]>;

const field = 'h-11 w-full rounded border border-edge bg-paper px-3 text-base text-ink focus:border-oxblood focus:outline-none sm:h-10 sm:text-sm';
const quiet = 'min-h-[44px] rounded border border-edge bg-paper px-4 text-sm font-semibold hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]';
const strong = 'min-h-[44px] rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px]';

/** Saving with progress. After a failure only the photos that are left are tried again, with the same change. */
const useSaving = (onSave: SaveSeries, onClose: () => void) => {
  const [work, setWork] = useState<{ left: string[]; total: number; change: Change } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const run = async (left: string[], total: number, change: Change) => {
    if (!left.length) return onClose();
    setWork({ left, total, change }); setProgress(0);
    const remaining = await onSave(left, change, setProgress);
    setProgress(null);
    if (!remaining.length) return onClose();
    setWork({ left: remaining, total, change });
  };
  return {
    saving: progress !== null, failed: Boolean(work) && progress === null, work, progress: progress ?? 0,
    start: (photos: Photo[], change: Change) => { const ids = photos.filter(photo => change(photo) !== photo).map(photo => photo.id); return run(ids, ids.length, change); },
    retry: () => work && run(work.left, work.total, work.change),
  };
};

const Shell: React.FC<React.PropsWithChildren<{ title: string; note: string; language: Language; onClose: () => void; saver: ReturnType<typeof useSaving>; actions: React.ReactNode; onSubmit: () => void }>> =
  ({ title, note, language, onClose, saver, actions, onSubmit, children }) => {
    const t = translations[language];
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const { saving, failed, work, progress } = saver;
    usePageScrollLock(true);
    useLayoutEffect(() => {
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const element = dialog.current;
      element?.showModal();
      element?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
      return () => { if (element?.open) element.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
    }, []);
    return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}
      className="m-auto max-h-[calc(100dvh-24px)] w-[min(520px,calc(100vw-24px))] overflow-y-auto border border-hairline bg-paper p-5 text-ink shadow-float backdrop:bg-[var(--scrim)] sm:p-6">
      <form onSubmit={event => { event.preventDefault(); if (saving) return; if (failed) void saver.retry(); else onSubmit(); }} className="space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-xl font-semibold">{title}</h2>
            <p className="text-sm tabular-nums text-ink-soft">{note}</p>
          </div>
          <button type="button" aria-label={t.close} disabled={saving} onClick={onClose} className="-mr-2 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded text-ink-soft hover:text-ink disabled:opacity-45"><X size={20} strokeWidth={1.5} aria-hidden="true" /></button>
        </div>
        {/* What was already saved has the entered values, so they stay until the rest is saved too. */}
        <fieldset disabled={saving || failed} className="min-w-0 space-y-4">{children}</fieldset>
        {failed && work && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-4 py-3 text-sm">{t.bulkFailed}: {work.left.length} / {work.total}. {t.bulkFailedHelp}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-hairline pt-4">
          {saving && work && <p role="status" className="mr-auto text-sm tabular-nums text-ink-soft">{t.bulkSaving} {work.total - work.left.length + progress} / {work.total}</p>}
          <button type="button" disabled={saving} onClick={onClose} className={quiet}>{failed ? t.close : t.treeCancel}</button>
          {failed && work ? <button type="submit" className={strong}>{t.bulkRetry} ({work.left.length})</button> : actions}
        </div>
      </form>
    </dialog>;
  };

interface AddProps { photos: Photo[]; /** Remembered as not belonging to the series. */ leftOut?: Photo[]; start?: 'new' | 'existing'; /** A photo that somebody else put in a series meanwhile stays there. */ withoutSeries?: boolean; series: PhotoSeries[]; language: Language; onSave: SaveSeries; onClose: () => void }

/** Puts the selected photos in a new or an existing series, or takes them out of theirs. */
export const AddToSeriesDialog: React.FC<AddProps> = ({ photos, leftOut, start = 'new', withoutSeries = false, series, language, onSave, onClose }) => {
  const t = translations[language];
  const [others] = useState(leftOut ?? []);
  const [chosen] = useState(photos); // the photos change on the page while they are saved
  const [known] = useState(() => [...series].sort((a, b) => a.name.localeCompare(b.name, language, { numeric: true })));
  const [mode, setMode] = useState<'new' | 'existing' | 'none'>(start === 'existing' && known.length ? 'existing' : 'new');
  const [name, setName] = useState('');
  const [existing, setExisting] = useState('');
  const [newId] = useState(() => crypto.randomUUID());
  const group = useId();
  const saver = useSaving(onSave, onClose);
  const target = mode === 'new' ? { id: newId, name: name.trim() } : mode === 'existing' ? known.find(item => item.id === existing) : null;
  const ready = mode === 'none' || Boolean(target?.name);
  const leaving = ready && mode !== 'none' ? chosen.filter(photo => photo.series && photo.series.id !== target?.id).length : 0;
  const modes = [['new', t.seriesNew], ...(known.length ? [['existing', t.seriesExisting]] : []), ...(chosen.some(photo => photo.series) ? [['none', t.seriesTakeOut]] : [])] as [typeof mode, string][];
  return <Shell title={t.seriesAdd} note={`${t.bulkSelected}: ${chosen.length}`} language={language} onClose={onClose} saver={saver}
    onSubmit={() => { if (ready) void saver.start(target ? [...chosen, ...others] : chosen, photo => withoutSeries && photo.series && photo.series.id !== target?.id ? photo : target && others.some(({ id }) => id === photo.id) ? notInSeries(photo, target.id) : putInSeries(photo, target ?? null)); }}
    actions={<button type="submit" disabled={saver.saving || !ready} className={strong}>{t.bulkSave} ({chosen.length})</button>}>
    <div className="flex flex-wrap gap-x-5">
      {modes.map(([value, label]) => <label key={value} className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm sm:min-h-[32px]">
        <input type="radio" name={group} checked={mode === value} onChange={() => setMode(value)} className="h-4 w-4 accent-[rgb(var(--rk-action))]" />{label}
      </label>)}
    </div>
    {mode === 'new' && <input type="text" data-autofocus aria-label={t.seriesName} placeholder={t.seriesNameExample} autoComplete="off" maxLength={120} value={name} onChange={event => setName(event.target.value)} className={field} />}
    {mode === 'existing' && <select aria-label={t.seriesChoose} value={existing} onChange={event => setExisting(event.target.value)} className={field}>
      <option value="" disabled>{t.seriesChoose}</option>
      {known.map(item => <option key={item.id} value={item.id}>{[item.name, seriesDates(item.photos, language), item.photos.length].filter(Boolean).join(' · ')}</option>)}
    </select>}
    {leaving > 0 && <p role="note" className="text-sm font-semibold text-oxblood">{t.seriesLeaving}: {leaving}</p>}
  </Shell>;
};

interface EditProps { series: PhotoSeries; language: Language; onSave: SaveSeries; onClose: () => void }

/** Name and cover of a series, or its end. */
export const EditSeriesDialog: React.FC<EditProps> = ({ series, language, onSave, onClose }) => {
  const t = translations[language];
  const [edited] = useState(series);
  const [name, setName] = useState(edited.name);
  const [coverId, setCoverId] = useState(edited.cover.id);
  const [dissolving, setDissolving] = useState(false);
  const group = useId();
  const saver = useSaving(onSave, onClose);
  const covers = useMemo(() => edited.photos.map(photo => ({ id: photo.id, label: photo.description || photo.fileName, src: hasThumbnail(photo) ? photo.thumbnailUrl : photo.restoredUrl || photo.originalUrl })), [edited]);
  const save = () => {
    if (dissolving) void saver.start(edited.photos, photo => editSeries(photo, edited.id, null));
    else if (name.trim()) void saver.start(edited.photos, photo => editSeries(photo, edited.id, { name: name.trim(), coverId }));
  };
  return <Shell title={t.seriesEdit} note={`${t.seriesPhotos}: ${edited.photos.length}`} language={language} onClose={onClose} saver={saver} onSubmit={save}
    actions={dissolving ? <button type="submit" disabled={saver.saving} className={strong}>{t.seriesDissolveConfirm}</button>
      : <button type="submit" disabled={saver.saving || !name.trim()} className={strong}>{t.bulkSave}</button>}>
    {dissolving ? <p role="alert" className="text-sm">{t.seriesDissolveHelp}</p> : <>
      <label className="block space-y-1.5 text-sm font-semibold"><span>{t.seriesName}</span>
        <input type="text" autoComplete="off" maxLength={120} value={name} onChange={event => setName(event.target.value)} className={`${field} font-normal`} />
      </label>
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-semibold">{t.seriesCover}</legend>
        <div className="grid max-h-[40dvh] grid-cols-3 gap-2 overflow-y-auto p-1 sm:grid-cols-4">
          {covers.map(({ id, label, src }) => <label key={id} title={label} className="relative block aspect-square cursor-pointer bg-vellum outline outline-2 outline-offset-1 outline-transparent has-[:checked]:outline-action has-[:focus-visible]:outline-oxblood">
            <input type="radio" name={group} aria-label={label} checked={coverId === id} onChange={() => setCoverId(id)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
            <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
          </label>)}
        </div>
      </fieldset>
      <button type="button" onClick={() => setDissolving(true)} className="min-h-[44px] text-sm font-semibold text-oxblood underline underline-offset-2 sm:min-h-[32px]">{t.seriesDissolve}</button>
    </>}
  </Shell>;
};
