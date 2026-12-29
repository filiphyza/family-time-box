import type { Photo } from '../types';
import { isAiMetadata } from '../components/AiSuggestionBadge';
import { validSimilarityIndex } from '../services/sceneEmbedding';
import { currentPhotoId } from './duplicatePairs';
import { personNameKey } from './people';
import { applyBulkEdit, type DetailField } from './photoDetails';
import { collectSeries, dateSpan, notInSeries, type PhotoSeries } from './photoSeries';

/** What Review can suggest about series. Nothing of it is stored; only what the family declined is. */
export type SeriesSuggestion =
  /** `similar`: the photos of the series that look most like this one. */
  | { kind: 'join'; series: PhotoSeries; similar: Photo[] }
  /** `photos`: those of the series that lack the value; `known` have it. */
  | { kind: 'value'; field: DetailField; value: string; series: PhotoSeries; photos: Photo[]; known: number }
  /** Photos without a series that belong together, this one first. */
  | { kind: 'new'; photos: Photo[] };
export type SeriesSuggester = (photo: Photo) => SeriesSuggestion[];

// Fitted on 1,107 photos in 101 series of the family archive on December 29, 2026; see SERIES_SUGGESTIONS.md.
const WEIGHTS = { closest: 6.73, closestThree: 5.81, exactDate: 1.05, dateRulesOut: -6.01, place: 4.40, otherPlace: -1.58, people: 2.50, start: -8.12 };
export const SERIES_SHARE = 0.5;
export const TOGETHER_FROM = 0.65;
const EXACT = 65535; // similarities are kept as whole numbers, to take a quarter of the space
const MIN_EVIDENCE = 2, MIN_GROUP = 3, SHOWN = 3;

const MARKS = { dateOfPhoto: 'date', location: 'location' } as const;
const placeKey = (value?: string) => (value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
/** The value as entered by people; a suggestion nobody confirmed says nothing. */
const entered = (photo: Photo, field: DetailField): string => isAiMetadata(photo, field) ? '' : photo[field] || '';
const namesOf = (photo: Photo): string[] => {
  const guessed = new Set((photo.faceTags || []).filter(tag => tag.aiSuggested).map(tag => personNameKey(tag.name)));
  return [...new Set((photo.people || []).map(personNameKey))].filter(name => !guessed.has(name));
};
/** Whether two dates can mean the same day. */
const overlap = (a: string, b: string): boolean => {
  const one = dateSpan(a), other = dateSpan(b);
  return Boolean(one && other && one[0] <= other[1] && other[0] <= one[1]);
};
const isDay = (date: string) => date.length === 10;

/** What a photo is compared by. */
export interface SeriesClues { date: string; place: string; names: string[] }
export const seriesClues = (photo: Photo): SeriesClues => {
  const date = entered(photo, 'dateOfPhoto');
  return { date: dateSpan(date) ? date : '', place: placeKey(entered(photo, 'location')), names: namesOf(photo) };
};

/** How well a photo fits a series, by the other photos of it; `similarities` are those to the same photos. */
export const seriesFit = (photo: SeriesClues, members: SeriesClues[], similarities: number[]): number => {
  const top = [...similarities].sort((a, b) => b - a), closest = top[0], second = top[1] ?? closest, third = top[2] ?? second;
  let score = WEIGHTS.start + WEIGHTS.closest * closest + WEIGHTS.closestThree * (closest + second + third) / 3;
  const dates = photo.date ? [...new Set(members.map(member => member.date).filter(Boolean))] : [];
  if (dates.length) {
    const possible = dates.filter(date => overlap(photo.date, date));
    if (!possible.length) score += WEIGHTS.dateRulesOut;
    else if (isDay(photo.date) && possible.some(isDay)) score += WEIGHTS.exactDate * 3;
    else if (photo.date.length > 4 && possible.some(date => date.length > 4)) score += WEIGHTS.exactDate * 2;
  }
  if (photo.place) {
    const same = members.filter(member => member.place === photo.place).length;
    if (same) score += WEIGHTS.place * same / members.length;
    else if (members.some(member => member.place)) score += WEIGHTS.otherPlace;
  }
  if (photo.names.length) {
    const shared = photo.names.reduce((sum, name) => sum + members.filter(member => member.names.includes(name)).length / members.length, 0);
    score += WEIGHTS.people * shared / photo.names.length;
  }
  return score;
};

/** The best of several series, unless none of them is likely enough. */
export const pickSeries = <T>(fits: { series: T; score: number }[]): T | undefined => {
  if (!fits.length) return undefined;
  const best = fits.reduce((a, b) => b.score > a.score ? b : a), top = Math.max(0, best.score);
  const share = Math.exp(best.score - top) / (Math.exp(-top) + fits.reduce((sum, { score }) => sum + Math.exp(score - top), 0));
  return share >= SERIES_SHARE ? best.series : undefined;
};

const contains = (rough: string, exact: string) => exact === rough || exact.startsWith(`${rough}-`);
const isUnsure = (photo: Photo, field: DetailField) => Boolean(photo.unconfirmed?.[MARKS[field]]);

/** The date or place that at least two photos have for certain and none contradicts. */
export const agreedValue = (photos: Photo[], field: DetailField): { value: string; known: number } | undefined => {
  const all = photos.flatMap(photo => { const value = entered(photo, field).trim(); return value ? [{ value, key: field === 'location' ? placeKey(value) : value, sure: !isUnsure(photo, field) }] : []; });
  const sure = all.filter(item => item.sure);
  if (sure.length < MIN_EVIDENCE) return undefined;
  const best = field === 'location' ? sure[0] : sure.reduce((a, b) => b.value.length > a.value.length ? b : a);
  if (field === 'dateOfPhoto' && !dateSpan(best.value)) return undefined;
  const same = sure.filter(item => item.key === best.key);
  if (same.length < MIN_EVIDENCE || !all.every(item => field === 'location' ? item.key === best.key : contains(item.value, best.value))) return undefined;
  return { value: best.value, known: same.length };
};

const sameDetail = (field: DetailField, one: string | undefined, other: string) => field === 'location' ? placeKey(one) === placeKey(other) : one === other;
/** Whether the photo can take the value of its series: it has none, or for a date a rougher one, and nobody declined it. */
export const lacksValue = (photo: Photo, field: DetailField, value: string): boolean => {
  if (isAiMetadata(photo, field) || sameDetail(field, photo.notFromSeries?.[MARKS[field]], value)) return false;
  const own = photo[field]?.trim() || '';
  return !own || field === 'dateOfPhoto' && own !== value && contains(own, value);
};

/** For each photo, those the family declined together with it. */
const declinedWith = (photos: Photo[]): Map<string, Set<string>> => {
  const currentId = currentPhotoId(photos), found = new Map<string, Set<string>>();
  const add = (one: string, other: string) => { const known = found.get(one); if (known) known.add(other); else found.set(one, new Set([other])); };
  for (const photo of photos) for (const id of photo.notWith ?? []) { const other = currentId(id); add(photo.id, other); add(other, photo.id); }
  return found;
};
/** Work in short slices: once `due`, wait for `rest`, which is false when the work was stopped. */
interface Pace { due: () => boolean; rest: () => Promise<boolean> }
export interface SimilarPair { first: Photo; second: Photo; similarity: number }

/**
 * Groups of photos that belong together, joined from the most similar pair down; no group holds two photos that cannot.
 * Undefined when it was stopped.
 */
export const groupTogether = async (photos: Photo[], pairs: SimilarPair[], pace: Pace): Promise<Photo[][] | undefined> => {
  const apart = declinedWith(photos), position = new Map(photos.map((photo, index) => [photo.id, index]));
  // Similarities are whole numbers, so sorting is putting them into boxes.
  const boxes: SimilarPair[][] = [];
  for (const pair of pairs) {
    (boxes[Math.round(pair.similarity * EXACT)] ??= []).push(pair);
    if (pace.due() && !await pace.rest()) return undefined;
  }
  // Each group knows its dates and what was declined with it, so that two groups need no comparing photo by photo.
  interface Group { photos: Photo[]; ids: Set<string>; dates: Set<string>; apart: Set<string> }
  const groups = new Map<string, Group>();
  const groupOf = (photo: Photo): Group => {
    const known = groups.get(photo.id);
    if (known) return known;
    const { date } = seriesClues(photo), group = { photos: [photo], ids: new Set([photo.id]), dates: new Set(date ? [date] : []), apart: new Set(apart.get(photo.id)) };
    groups.set(photo.id, group);
    return group;
  };
  const cannot = (one: Group, other: Group) => {
    for (const a of one.dates) for (const b of other.dates) if (!overlap(a, b)) return true;
    const [few, many] = one.apart.size <= other.ids.size ? [one.apart, other.ids] : [other.ids, one.apart];
    for (const id of few) if (many.has(id)) return true;
    return false;
  };
  for (const similarity of Object.keys(boxes).map(Number).reverse()) for (const { first, second } of boxes[similarity]) {
    if (pace.due() && !await pace.rest()) return undefined;
    let one = groupOf(first), other = groupOf(second);
    if (one === other || cannot(one, other)) continue;
    if (one.photos.length < other.photos.length) [one, other] = [other, one];
    for (const photo of other.photos) { one.photos.push(photo); one.ids.add(photo.id); groups.set(photo.id, one); }
    for (const date of other.dates) one.dates.add(date);
    for (const id of other.apart) one.apart.add(id);
  }
  return [...new Set(groups.values())].filter(group => group.photos.length >= MIN_GROUP).map(group => group.photos.sort((a, b) => position.get(a.id)! - position.get(b.id)!));
};

const unit = (embedding: number[]): Float32Array => {
  const norm = Math.hypot(...embedding) || 1;
  return Float32Array.from(embedding, value => value / norm);
};

/**
 * Compares the photos without a series with all others. That is a lot of arithmetic, so it runs in short slices, and
 * what was compared once is kept: a new photo is compared with the others, nothing more.
 */
export class SeriesFinder {
  private slots = new Map<number[], number>(); // by the saved fingerprint
  private vectors: Float32Array[] = [];
  private rows = new Map<number[], Uint16Array>(); // similarity to every slot
  private found = new Map<string, SeriesSuggestion[]>();

  /** False when it was stopped; the next update carries on from there. */
  async update(photos: Photo[], pause: () => Promise<void>, stopped: () => boolean): Promise<boolean> {
    let sliceEnd = performance.now() + 8;
    const due = () => performance.now() > sliceEnd;
    const rest = async () => {
      if (!due()) return true;
      await pause();
      sliceEnd = performance.now() + 8;
      return !stopped();
    };
    const usable = new Map<string, { fingerprint: number[]; slot: number }>();
    for (const photo of photos) {
      if (validSimilarityIndex(photo) && photo.similarityIndex.descriptor.deviation >= 8) {
        const fingerprint = photo.similarityIndex.descriptor.embedding;
        let slot = this.slots.get(fingerprint);
        if (slot === undefined) { slot = this.vectors.length; this.slots.set(fingerprint, slot); this.vectors.push(unit(fingerprint)); }
        usable.set(photo.id, { fingerprint, slot });
      }
      if (!await rest()) return false;
    }
    const single = photos.filter(photo => !photo.series && usable.has(photo.id));
    const similarity = (one: Photo, other: Photo) => this.rows.get(usable.get(one.id)!.fingerprint)![usable.get(other.id)!.slot] / EXACT;
    for (const photo of single) {
      const { fingerprint, slot } = usable.get(photo.id)!, row = this.rows.get(fingerprint), from = row?.length ?? 0;
      if (from < this.vectors.length) {
        const grown = new Uint16Array(this.vectors.length), own = this.vectors[slot];
        if (row) grown.set(row);
        for (let other = from; other < grown.length; other++) {
          const vector = this.vectors[other];
          let sum = 0;
          for (let index = 0; index < own.length; index++) sum += own[index] * vector[index];
          grown[other] = Math.round(Math.min(1, Math.max(0, sum)) * EXACT);
        }
        this.rows.set(fingerprint, grown);
      }
      if (!await rest()) return false;
    }

    const found = new Map<string, SeriesSuggestion[]>(), allSeries = collectSeries(photos);
    const add = (photo: Photo, suggestion: SeriesSuggestion) => found.set(photo.id, [...found.get(photo.id) ?? [], suggestion]);
    const compared = allSeries.map(series => { const members = series.photos.filter(photo => usable.has(photo.id)); return { series, members, clues: members.map(seriesClues) }; }).filter(({ members }) => members.length);
    const left: Photo[] = [];
    for (const photo of single) {
      const clues = seriesClues(photo);
      const fits = compared.filter(({ series }) => !photo.notInSeries?.includes(series.id))
        .map(item => ({ series: item, score: seriesFit(clues, item.clues, item.members.map(member => similarity(photo, member))) }));
      const best = pickSeries(fits);
      if (best) add(photo, { kind: 'join', series: best.series, similar: [...best.members].sort((a, b) => similarity(photo, b) - similarity(photo, a)).slice(0, SHOWN) });
      else left.push(photo);
      if (!await rest()) return false;
    }
    for (const series of allSeries) for (const field of ['dateOfPhoto', 'location'] as const) {
      const agreed = agreedValue(series.photos, field);
      if (!agreed) continue;
      const lacking = series.photos.filter(photo => lacksValue(photo, field, agreed.value));
      for (const photo of lacking) add(photo, { kind: 'value', field, ...agreed, series, photos: [photo, ...lacking.filter(other => other !== photo)] });
    }
    const pairs: SimilarPair[] = [];
    for (const [index, first] of left.entries()) {
      for (const second of left.slice(index + 1)) { const value = similarity(first, second); if (value >= TOGETHER_FROM) pairs.push({ first, second, similarity: value }); }
      if (!await rest()) return false;
    }
    // The declined pairs may be written on photos of any series.
    const groups = await groupTogether(photos, pairs, { due, rest });
    if (!groups) return false;
    for (const group of groups) for (const photo of group) add(photo, { kind: 'new', photos: [photo, ...group.filter(other => other !== photo)] });
    this.found = found;
    return true;
  }

  /** What was found, as far as it still holds for the photo as it is now. */
  suggest: SeriesSuggester = photo => (this.found.get(photo.id) ?? []).filter(suggestion =>
    suggestion.kind === 'join' ? !photo.series && !photo.notInSeries?.includes(suggestion.series.id)
      : suggestion.kind === 'value' ? photo.series?.id === suggestion.series.id && lacksValue(photo, suggestion.field, suggestion.value)
        : !photo.series && !suggestion.photos.some(other => photo.notWith?.includes(other.id)));
}

// --- What an answer does to a stored photo. It may have changed since, so each looks again.

export const takeSeriesValue = (photo: Photo, { field, value, series }: SeriesSuggestion & { kind: 'value' }): Photo =>
  photo.series?.id === series.id && lacksValue(photo, field, value) ? applyBulkEdit(photo, { [field]: { value, unconfirmed: false } }) : photo;
export const declineSeriesValue = (photo: Photo, { field, value }: SeriesSuggestion & { kind: 'value' }): Photo =>
  sameDetail(field, photo.notFromSeries?.[MARKS[field]], value) ? photo : { ...photo, notFromSeries: { ...photo.notFromSeries, [MARKS[field]]: value } };
export { notInSeries };
/** None of these photos form a series with each other. */
export const declineTogether = (photo: Photo, ids: string[]): Photo => {
  const later = ids.slice(ids.indexOf(photo.id) + 1).filter(id => !photo.notWith?.includes(id));
  return later.length && ids.includes(photo.id) ? { ...photo, notWith: [...photo.notWith ?? [], ...later] } : photo;
};
