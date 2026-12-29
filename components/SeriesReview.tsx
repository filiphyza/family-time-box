import React, { useEffect, useState } from 'react';
import type { Language, Photo } from '../types';
import { formatPartialDate } from '../utils/partialDates';
import { putInSeries, seriesDates } from '../utils/photoSeries';
import { declineSeriesValue, declineTogether, notInSeries, takeSeriesValue, type SeriesSuggestion } from '../utils/seriesSuggestions';
import { seriesSuggestionTranslations } from '../utils/seriesSuggestionTranslations';
import { displaySource, hasThumbnail } from '../utils/thumbnails';
import { AiSuggestionBadge } from './AiSuggestionBadge';
import { ModalDialog } from './ModalDialog';

/** What became of an answer: ids of the photos that were changed, and of those that somebody else had changed before. */
export interface SeriesOutcome { saved: string[]; untouched: string[]; failed: number; series?: string }
export type SayOutcome = (outcome: SeriesOutcome) => string;
export interface SeriesAnswers {
  /** Changes the stored photos, says what became of it, and offers to undo it. Trying the same `step` again after a failure adds to it. */
  save: (step: string, ids: string[], change: (stored: Photo) => Photo, say: SayOutcome) => Promise<void>;
  /** Opens the window that adds photos to a series; those left out are remembered as not belonging to it. */
  choose: (ids: string[], leftOut: string[], start: 'new' | 'existing', say: SayOutcome) => void;
  /** The last answer is being undone. */
  undoing: boolean;
}
interface Props { photo: Photo; suggestion: SeriesSuggestion; answers: SeriesAnswers; language: Language }

const quiet = 'min-h-[40px] rounded border border-edge px-3 text-sm font-semibold text-ink hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]';
const strong = 'min-h-[40px] rounded bg-action px-3 text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px]';
const nameOf = (photo: Photo) => photo.description || photo.fileName;

/** One suggestion about series in the review, with its answers. */
export const SeriesReview: React.FC<Props> = ({ photo, suggestion, answers, language }) => {
  const t = seriesSuggestionTranslations[language];
  const [large, setLarge] = useState<Photo | null>(null);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [working, setSaving] = useState(false), saving = working || answers.undoing;
  const subject = suggestion.kind === 'new' ? 'new' : `${suggestion.kind}:${suggestion.series.id}:${suggestion.kind === 'value' ? `${suggestion.field}:${suggestion.value}` : ''}`;
  useEffect(() => { setLeftOut(new Set()); }, [subject]);
  const listed = suggestion.kind === 'join' ? suggestion.similar : suggestion.photos;
  const chosen = listed.filter(({ id }) => !leftOut.has(id)).map(({ id }) => id), left = listed.filter(({ id }) => leftOut.has(id)).map(({ id }) => id);
  const step = `${subject}:${suggestion.kind === 'join' ? photo.id : suggestion.kind === 'new' ? listed.map(({ id }) => id).sort().join() : ''}`;
  const save = async (ids: string[], change: (stored: Photo) => Photo, say: SayOutcome) => { setSaving(true); await answers.save(step, ids, change, say); setSaving(false); };
  /** `wanted`: the photos that were to change; the others only remember that they were left out. */
  const say = (done: (count: number, series?: string) => string, wanted: string[] = []): SayOutcome => ({ saved, untouched, failed, series }) => {
    const elsewhere = untouched.filter(id => wanted.includes(id)).length, count = wanted.length ? saved.filter(id => !left.includes(id)).length : saved.length;
    return [saved.length ? done(count, series) : '', failed ? t.failed(failed) : '', elsewhere ? t.elsewhere(elsewhere) : ''].filter(Boolean).join(' ');
  };

  const view = (item: Photo, caption?: string) => <figure key={item.id} className="min-w-0 space-y-1">
    <div className="relative">
      <button type="button" aria-label={`${t.enlarge}: ${nameOf(item)}`} onClick={() => setLarge(item)} className="block aspect-square w-full overflow-hidden rounded border border-edge bg-vellum">
        <img src={hasThumbnail(item) ? item.thumbnailUrl : displaySource(item)} alt="" loading="lazy" decoding="async" className={`h-full w-full object-cover ${leftOut.has(item.id) ? 'opacity-40' : ''}`} />
      </button>
      {suggestion.kind !== 'join' && <label className="absolute left-0 top-0 flex h-10 w-10 cursor-pointer items-start justify-start p-1.5">
        <input type="checkbox" aria-label={`${t.include}: ${nameOf(item)}`} checked={!leftOut.has(item.id)} disabled={saving} className="h-5 w-5 cursor-pointer accent-[rgb(var(--rk-action))]"
          onChange={() => setLeftOut(current => { const next = new Set(current); if (!next.delete(item.id)) next.add(item.id); return next; })} />
      </label>}
    </div>
    {caption && <figcaption className="break-words text-xs text-ink-soft">{caption}</figcaption>}
  </figure>;
  const date = (value: string) => value ? formatPartialDate(value, language) : t.noDate;

  let title: string, note = '', value = '', buttons: React.ReactNode, captions = (item: Photo) => item.id === photo.id ? t.thisPhoto : date(item.dateOfPhoto);
  if (suggestion.kind === 'join') {
    const { series } = suggestion;
    title = t.series; value = series.name; note = [seriesDates(series.photos, language), t.photos(series.photos.length)].filter(Boolean).join(' · ');
    buttons = <>
      <button type="button" className={strong} onClick={() => void save([photo.id], stored => stored.series ? stored : putInSeries(stored, series), say(() => t.joined(series.name), [photo.id]))}>{t.join}</button>
      <button type="button" className={quiet} onClick={() => answers.choose([photo.id], [], 'existing', say((_, name) => t.joined(name ?? ''), [photo.id]))}>{t.another}</button>
      <button type="button" className={quiet} onClick={() => void save([photo.id], stored => notInSeries(stored, series.id), say(() => t.notJoined(series.name)))}>{t.declineJoin}</button>
    </>;
  } else if (suggestion.kind === 'value') {
    const { field, series, known } = suggestion;
    title = field === 'location' ? t.placeFrom : t.dateFrom; value = field === 'location' ? suggestion.value : date(suggestion.value);
    note = `${series.name} · ${t.known(known, series.photos.length)}`;
    if (field === 'dateOfPhoto') captions = item => `${item.dateOfPhoto ? date(item.dateOfPhoto) : t.noDate} → ${value}`;
    buttons = <>
      <button type="button" disabled={!chosen.length} className={strong} onClick={() => void save([...chosen, ...left], stored => leftOut.has(stored.id) ? declineSeriesValue(stored, suggestion) : takeSeriesValue(stored, suggestion), say(count => count ? t.taken(value, count) : t.notTaken(value), chosen))}>{t.take(chosen.length)}</button>
      <button type="button" className={quiet} onClick={() => void save(listed.map(({ id }) => id), stored => declineSeriesValue(stored, suggestion), say(() => t.notTaken(value)))}>{t.declineValue}</button>
    </>;
  } else {
    title = t.together;
    const ids = listed.map(({ id }) => id);
    buttons = <>
      <button type="button" disabled={chosen.length < 2} className={strong} onClick={() => answers.choose(chosen, left, 'new', say((count, name) => t.added(name ?? '', count), chosen))}>{t.make}</button>
      <button type="button" className={quiet} onClick={() => void save(ids, stored => declineTogether(stored, ids), say(() => t.notTogether))}>{t.declineTogether}</button>
    </>;
  }
  return <section aria-label={title} className="space-y-2 border-t border-hairline pt-3">
    <p className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">{title}<AiSuggestionBadge language={language} compact /></p>
    {(value || note) && <div>{value && <p className="break-words text-sm font-semibold text-ink">{value}</p>}{note && <p className="break-words text-xs text-ink-soft">{note}</p>}</div>}
    <div className="grid max-h-[50dvh] grid-cols-3 gap-2 overflow-y-auto">{listed.map(item => view(item, captions(item)))}</div>
    <fieldset disabled={saving} className="flex min-w-0 flex-wrap gap-2">{buttons}</fieldset>
    {working && <p role="status" className="text-xs text-ink-soft">{t.saving}</p>}
    {large && <ModalDialog title={nameOf(large)} note={large.dateOfPhoto ? date(large.dateOfPhoto) : undefined} language={language} wide onClose={() => setLarge(null)}>
      <img src={displaySource(large)} alt={nameOf(large)} className="mx-auto max-h-[75dvh] max-w-full object-contain" />
    </ModalDialog>}
  </section>;
};
