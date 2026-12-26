import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Language, Photo } from '../types';
import { usePageScrollLock } from '../hooks/useOverlay';
import { locationKey } from '../utils/locations';
import { formatPartialDate } from '../utils/partialDates';
import type { BulkEdit, DetailField } from '../utils/photoDetails';
import { translations } from '../utils/translations';
import { PhotoDateField } from './PhotoDateField';
import { UnconfirmedCheckbox } from './Unconfirmed';

type Mode = 'keep' | 'set' | 'remove';
const MODES: Mode[] = ['keep', 'set', 'remove'];

interface Props {
  photos: Photo[];
  knownLocations: string[];
  language: Language;
  /** Saves one photo after another; resolves to the ids that could not be saved. */
  onSave: (ids: string[], edit: BulkEdit, onProgress: (done: number) => void) => Promise<string[]>;
  onClose: () => void;
}

const valueOf = (photo: Photo, field: DetailField) => photo[field]?.trim() || '';

/** Enters one date, one place, or both on all chosen photos. Nothing changes until a field is switched from "leave". */
export const BulkEditDialog: React.FC<Props> = ({ photos, knownLocations, language, onSave, onClose }) => {
  const t = translations[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId(), listId = useId(), groupName = useId();
  // The photos change on the page while they are saved; the dialog keeps to what was chosen.
  const [chosen] = useState(photos);
  const [left, setLeft] = useState(() => photos.map(photo => photo.id));
  const shared = (field: DetailField) => chosen.every(photo => valueOf(photo, field) === valueOf(chosen[0], field)) ? valueOf(chosen[0], field) : '';
  const [modes, setModes] = useState<Record<DetailField, Mode>>({ dateOfPhoto: 'keep', location: 'keep' });
  const [values, setValues] = useState<Record<DetailField, string>>(() => ({ dateOfPhoto: shared('dateOfPhoto'), location: shared('location') }));
  const [unsure, setUnsure] = useState<Record<DetailField, boolean>>({ dateOfPhoto: false, location: false });
  const [dateInvalid, setDateInvalid] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const saving = progress !== null;
  const started = failed || saving; // the photos already saved have these values, so they stay

  usePageScrollLock(true);
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);

  const entered = (field: DetailField) => modes[field] === 'remove' ? '' : values[field].trim();
  const incomplete = (field: DetailField) => modes[field] === 'set' && (!entered(field) || (field === 'dateOfPhoto' && dateInvalid));
  const ready = (modes.dateOfPhoto !== 'keep' || modes.location !== 'keep') && !incomplete('dateOfPhoto') && !incomplete('location');

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    const edit: BulkEdit = {};
    for (const field of ['dateOfPhoto', 'location'] as const) if (modes[field] !== 'keep') edit[field] = { value: entered(field), unconfirmed: unsure[field] };
    setProgress(0); setFailed(false);
    const remaining = await onSave(left, edit, setProgress);
    setProgress(null);
    if (!remaining.length) return onClose();
    setLeft(remaining); setFailed(true);
  };

  const section = (field: DetailField, title: string, texts: Record<Mode, string>, input: React.ReactNode) => {
    const counts = new Map<string, number>();
    for (const photo of chosen) counts.set(valueOf(photo, field), (counts.get(valueOf(photo, field)) || 0) + 1);
    const current = [...counts].sort((a, b) => b[1] - a[1]);
    const shown = (value: string) => !value ? t.bulkNoValue : field === 'dateOfPhoto' ? formatPartialDate(value, language) : value;
    const same = (value: string) => field === 'location' ? locationKey(value) === locationKey(entered(field)) : value === entered(field);
    const replaced = modes[field] === 'keep' || incomplete(field) ? 0 : chosen.filter(photo => valueOf(photo, field) && !same(valueOf(photo, field))).length;
    return <fieldset disabled={started} className="min-w-0 space-y-3 border-t border-hairline pt-4">
      <legend className="float-left mb-1 w-full text-base font-semibold text-ink">{title}</legend>
      <p className="clear-both text-sm text-ink-soft">
        {t.bulkNow}: {current.slice(0, 3).map(([value, count]) => current.length > 1 ? `${shown(value)} (${count})` : shown(value)).join(' · ')}{current.length > 3 && ` · +${current.length - 3}`}
      </p>
      <div className="flex flex-wrap gap-x-5">
        {MODES.map(mode => <label key={mode} className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-ink sm:min-h-[32px]">
          <input type="radio" name={`${groupName}-${field}`} aria-label={`${title}: ${texts[mode]}`} checked={modes[field] === mode} onChange={() => setModes(value => ({ ...value, [field]: mode }))}
            className="h-4 w-4 accent-[rgb(var(--rk-action))]" />{texts[mode]}
        </label>)}
      </div>
      {modes[field] === 'set' && <div className="space-y-2">
        {input}
        <UnconfirmedCheckbox language={language} field={title} checked={unsure[field]} onChange={value => setUnsure(marks => ({ ...marks, [field]: value }))} />
      </div>}
      {replaced > 0 && <p role="note" className="text-sm font-semibold text-oxblood">{field === 'dateOfPhoto' ? t.bulkReplacesDates : t.bulkReplacesPlaces}: {replaced}</p>}
    </fieldset>;
  };

  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}
    className="m-auto max-h-[calc(100dvh-24px)] w-[min(520px,calc(100vw-24px))] overflow-y-auto border border-hairline bg-paper p-5 text-ink shadow-float backdrop:bg-[var(--scrim)] sm:p-6">
    <form onSubmit={save} className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={titleId} className="text-xl font-semibold">{t.bulkTitle}</h2>
          <p className="text-sm text-ink-soft">{t.bulkSelected}: <span className="tabular-nums">{chosen.length}</span></p>
        </div>
        <button type="button" aria-label={t.close} disabled={saving} onClick={onClose} className="-mr-2 -mt-1 flex h-11 w-11 items-center justify-center rounded text-ink-soft hover:text-ink disabled:opacity-45"><X size={20} strokeWidth={1.5} aria-hidden="true" /></button>
      </div>
      {section('dateOfPhoto', t.dateTaken, { keep: t.bulkKeep, set: t.bulkSetDate, remove: t.bulkRemoveDate },
        <PhotoDateField value={values.dateOfPhoto} language={language} label={t.bulkNewDate} required onChange={date => setValues(value => ({ ...value, dateOfPhoto: date }))} onInvalidChange={setDateInvalid} />)}
      {section('location', t.location, { keep: t.bulkKeep, set: t.bulkSetPlace, remove: t.bulkRemovePlace }, <>
        <input type="text" aria-label={t.bulkNewPlace} placeholder={t.bulkNewPlace} list={listId} autoComplete="off" value={values.location}
          onChange={event => setValues(value => ({ ...value, location: event.target.value }))}
          className="h-11 w-full rounded border border-edge bg-paper px-3 text-base text-ink focus:border-oxblood focus:outline-none sm:h-10 sm:text-sm" />
        <datalist id={listId}>{knownLocations.map(place => <option key={place} value={place} />)}</datalist>
      </>)}
      {failed && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-4 py-3 text-sm">{t.bulkFailed}: {left.length} / {chosen.length}. {t.bulkFailedHelp}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-hairline pt-4">
        {saving && <p role="status" className="mr-auto text-sm tabular-nums text-ink-soft">{t.bulkSaving} {chosen.length - left.length + progress} / {chosen.length}</p>}
        <button type="button" disabled={saving} onClick={onClose} className="min-h-[44px] rounded border border-edge bg-paper px-4 text-sm font-semibold hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]">{failed ? t.close : t.treeCancel}</button>
        <button type="submit" disabled={saving || !ready} className="min-h-[44px] rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px]">{failed ? t.bulkRetry : t.bulkSave} ({left.length})</button>
      </div>
    </form>
  </dialog>;
};
