import type { Photo } from '../types';
import { isAiMetadata } from './aiMetadata';
import { sameValue } from './photoChanges';

export type DetailField = 'dateOfPhoto' | 'location';
export const DETAIL_FIELDS: readonly DetailField[] = ['dateOfPhoto', 'location'];
const MARKS = { dateOfPhoto: 'date', location: 'location' } as const; // names in photo.unconfirmed

/** A date or place entered by hand: no longer the AI's. An emptied one leaves nothing to be unsure about, and neither does a suggestion that was replaced. */
export const withPhotoDetail = (photo: Photo, field: DetailField, value: string): Photo => {
  const next: Photo = { ...photo, [field]: value, aiMetadata: { ...photo.aiMetadata } };
  delete next.aiMetadata![field];
  if (photo.autoSuggestions) next.autoSuggestions = { ...photo.autoSuggestions, metadata: false };
  const replaced = isAiMetadata(photo, field) && value !== photo[field];
  if ((!value.trim() || replaced) && photo.unconfirmed) next.unconfirmed = { ...photo.unconfirmed, [MARKS[field]]: false };
  return next;
};

/** While a date or place is typed: one that is again what it was when the typing began is also as sure as it was, and suggested if it was. */
export const withTypedBack = (photo: Photo, began: Photo): Photo => {
  let next = photo;
  for (const field of DETAIL_FIELDS) {
    if (photo[field] !== began[field]) continue;
    const suggestion = began.aiMetadata?.[field], mark = MARKS[field], marked = began.unconfirmed?.[mark];
    if (suggestion && !next.aiMetadata?.[field]) next = { ...next, aiMetadata: { ...next.aiMetadata, [field]: suggestion } };
    if (marked && !next.unconfirmed?.[mark]) next = { ...next, unconfirmed: { ...next.unconfirmed, [mark]: marked } };
  }
  return next;
};

/** What to enter on several photos at once. A field left out stays as it is on each; an empty value removes it. */
export type BulkEdit = Partial<Record<DetailField, { value: string; unconfirmed: boolean }>>;

export const applyBulkEdit = (photo: Photo, edit: BulkEdit): Photo => {
  let next = photo;
  for (const field of DETAIL_FIELDS) {
    const entered = edit[field];
    if (!entered) continue;
    next = withPhotoDetail(next, field, entered.value);
    const unconfirmed = Boolean(entered.value && entered.unconfirmed);
    if (Boolean(next.unconfirmed?.[MARKS[field]]) !== unconfirmed) next.unconfirmed = { ...next.unconfirmed, [MARKS[field]]: unconfirmed };
  }
  return next;
};

/** The part of a photo a bulk edit touches, kept for undoing it. */
export type PhotoDetails = Pick<Photo, DetailField | 'unconfirmed' | 'aiMetadata' | 'autoSuggestions' | 'series' | 'notInSeries' | 'notWith' | 'notFromSeries'>;
export const photoDetails = ({ dateOfPhoto, location, unconfirmed, aiMetadata, autoSuggestions, series, notInSeries, notWith, notFromSeries }: Photo): PhotoDetails =>
  ({ dateOfPhoto, location, unconfirmed, aiMetadata, autoSuggestions, series, notInSeries, notWith, notFromSeries });

/** Puts back what a bulk edit changed. A date, place or series changed again since then stays. */
export const undoBulkEdit = (photo: Photo, before: PhotoDetails, after: PhotoDetails): Photo => {
  const next: Photo = { ...photo };
  let kept = false;
  for (const field of DETAIL_FIELDS) {
    const mark = MARKS[field];
    const unsure = (details: PhotoDetails) => Boolean(details.unconfirmed?.[mark]);
    // Not part of the edit: somebody may have confirmed it since.
    if ((before[field] || '') === (after[field] || '') && unsure(before) === unsure(after) && sameValue(before.aiMetadata?.[field], after.aiMetadata?.[field])) continue;
    if ((photo[field] || '') !== (after[field] || '') || unsure(photo) !== unsure(after)) { kept = true; continue; }
    if (before[field] === undefined) delete next[field]; else next[field] = before[field]!;
    if (unsure(photo) !== unsure(before)) next.unconfirmed = { ...next.unconfirmed, [mark]: unsure(before) };
    const suggestion = before.aiMetadata?.[field];
    if (suggestion) next.aiMetadata = { ...next.aiMetadata, [field]: suggestion };
  }
  if (sameValue(photo.series, after.series)) { if (before.series) next.series = before.series; else delete next.series; }
  // What was declined about series; what somebody else declined since stays.
  for (const field of ['notInSeries', 'notWith'] as const) {
    const was = before[field] ?? [], became = after[field] ?? [];
    if (sameValue(was, became)) continue;
    const list = (photo[field] ?? []).filter(id => was.includes(id) || !became.includes(id));
    list.push(...was.filter(id => !became.includes(id) && !list.includes(id)));
    if (list.length) next[field] = list; else delete next[field];
  }
  for (const key of ['date', 'location'] as const) {
    const was = before.notFromSeries?.[key];
    if (was === after.notFromSeries?.[key] || photo.notFromSeries?.[key] !== after.notFromSeries?.[key]) continue;
    const { [key]: _declined, ...rest } = next.notFromSeries ?? {};
    next.notFromSeries = { ...rest, ...(was === undefined ? {} : { [key]: was }) };
    if (!Object.keys(next.notFromSeries).length) delete next.notFromSeries;
  }
  if (!kept && before.autoSuggestions && !sameValue(before.autoSuggestions, after.autoSuggestions)) next.autoSuggestions = before.autoSuggestions;
  return next;
};
