import type { Language, Photo, SeriesRef } from '../types';
import { yearSpan } from './archiveFilters';
import { formatDateRange, formatPartialDate, markUnconfirmed } from './partialDates';

/** Photos of one event. They keep the order they were given in. */
export interface PhotoSeries { id: string; name: string; photos: Photo[]; cover: Photo }
export type GalleryItem = { photo: Photo; series?: undefined } | { series: PhotoSeries; photo?: undefined };

const describe = (id: string, photos: Photo[]): PhotoSeries => {
  // A rename that was interrupted leaves two names; the one on most photos counts.
  const names = new Map<string, number>();
  for (const { series } of photos) names.set(series!.name, (names.get(series!.name) || 0) + 1);
  const name = [...names].sort((a, b) => b[1] - a[1])[0][0];
  return { id, name, photos, cover: photos.find(photo => photo.series!.cover) || photos[0] };
};

/** Every series among the photos, in the order of their first photos. */
export const collectSeries = (photos: Photo[]): PhotoSeries[] => {
  const members = new Map<string, Photo[]>();
  for (const photo of photos) if (photo.series) {
    const known = members.get(photo.series.id);
    if (known) known.push(photo); else members.set(photo.series.id, [photo]);
  }
  return [...members].map(([id, list]) => describe(id, list));
};

/** The gallery with one item per series, where its first photo was. */
export const groupPhotos = (photos: Photo[]): GalleryItem[] => {
  const series = new Map(collectSeries(photos).map(item => [item.id, item]));
  const items: GalleryItem[] = [];
  for (const photo of photos) {
    if (!photo.series) { items.push({ photo }); continue; }
    const group = series.get(photo.series.id);
    if (group && series.delete(group.id)) items.push({ series: group });
  }
  return items;
};

/** First and last day a date can mean, in milliseconds. */
export const dateSpan = (date: string): [number, number] | null => {
  if (!/^\d{4}/.test(date || '')) return null;
  const [year, month, day] = date.split('-').map(Number);
  return [Date.UTC(year, (month || 1) - 1, day || 1), day ? Date.UTC(year, month - 1, day) : Date.UTC(year, month || 12, 0)];
};

/** The series by how close their photos are in time, then by name; without a date, by name only. */
export const nearestSeries = (photo: Photo, series: PhotoSeries[]): PhotoSeries[] => {
  const own = dateSpan(photo.dateOfPhoto);
  const distance = ({ photos }: PhotoSeries) => {
    let closest = Infinity;
    if (own) for (const { dateOfPhoto } of photos) {
      const span = dateSpan(dateOfPhoto);
      if (span) closest = Math.min(closest, Math.max(0, own[0] - span[1], span[0] - own[1]));
    }
    return closest;
  };
  return series.map(item => ({ item, far: distance(item) }))
    .sort((a, b) => a.far === b.far ? a.item.name.localeCompare(b.item.name, undefined, { numeric: true }) : a.far - b.far)
    .map(({ item }) => item);
};

/** "August 3, 2003 – August 4, 2003", "1988–1990", one date, or nothing when none is known. */
export const seriesDates = (photos: Photo[], language: Language): string => {
  const known = [...new Set(photos.map(photo => photo.dateOfPhoto).filter(date => /^\d{4}/.test(date || '')))];
  // "2003" says nothing more beside "2003-08-04".
  const dates = known.filter(date => !known.some(other => other !== date && other.startsWith(date))).sort();
  if (!dates.length) return '';
  const first = dates[0], last = dates[dates.length - 1];
  const text = first === last ? formatPartialDate(first, language)
    : first.slice(0, 4) !== last.slice(0, 4) ? yearSpan(dates) : formatDateRange(first, last, language);
  const unsure = (date: string) => photos.every(photo => photo.dateOfPhoto !== date || photo.unconfirmed?.date);
  return markUnconfirmed(text, unsure(first) || unsure(last));
};

const withSeries = (photo: Photo, series: SeriesRef | null): Photo => {
  if (!series) {
    if (!photo.series) return photo;
    const { series: _left, ...rest } = photo;
    return rest;
  }
  const now = photo.series;
  return now && now.id === series.id && now.name === series.name && Boolean(now.cover) === Boolean(series.cover) ? photo : { ...photo, series };
};

/** Puts the photo in a series, or in none. A photo is in one series at most. */
export const putInSeries = (photo: Photo, series: { id: string; name: string } | null): Photo => {
  const next = withSeries(photo, series && { id: series.id, name: series.name, ...(photo.series?.id === series.id && photo.series.cover ? { cover: true } : {}) });
  // Taken out by hand: the review must not suggest the same series again.
  if (!series) return photo.series ? notInSeries(next, photo.series.id) : next;
  if (!next.notInSeries?.includes(series.id)) return next;
  return { ...next, notInSeries: next.notInSeries.filter(id => id !== series.id) };
};
/** The photo does not belong to this series. */
export const notInSeries = (photo: Photo, id: string): Photo => photo.notInSeries?.includes(id) ? photo : { ...photo, notInSeries: [...photo.notInSeries ?? [], id] };

/** Renames a series and sets its cover, or dissolves it. A photo moved elsewhere meanwhile stays there. */
export const editSeries = (photo: Photo, id: string, edit: { name: string; coverId: string } | null): Photo =>
  photo.series?.id !== id ? photo : withSeries(photo, edit && { id, name: edit.name, ...(photo.id === edit.coverId ? { cover: true } : {}) });
