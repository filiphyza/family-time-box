import type { Language, Photo } from '../types';
import { locationKey } from './locations';
import { comparePhotoDates, photoDateSortValue } from './photoDates';

export const PHOTO_SORT_FIELDS = ['date', 'location', 'upload'] as const;
export type PhotoSortField = typeof PHOTO_SORT_FIELDS[number];
export interface PhotoSort { field: PhotoSortField; direction: 'asc' | 'desc' }

export const defaultPhotoSort: PhotoSort = { field: 'date', direction: 'asc' };

/** Choosing a field starts with its usual direction: the latest uploads, otherwise the oldest or A first. */
export const sortByField = (field: PhotoSortField): PhotoSort => ({ field, direction: field === 'upload' ? 'desc' : 'asc' });

type SortablePhoto = Pick<Photo, 'dateOfPhoto' | 'uploadDate' | 'location'>;

/** Photos without the chosen value stay last in both directions; equal ones go oldest first. */
export const photoComparator = ({ field, direction }: PhotoSort, language: Language) => {
  const sign = direction === 'asc' ? 1 : -1;
  const collator = new Intl.Collator(language, { numeric: true });
  const compare = <T,>(a: T | undefined, b: T | undefined, order: (a: T, b: T) => number) =>
    a === undefined || b === undefined ? Number(a === undefined) - Number(b === undefined) : sign * order(a, b);
  const byNumber = (a: number, b: number) => a - b;
  const dateOf = (photo: SortablePhoto) => { const value = photoDateSortValue(photo); return Number.isFinite(value) ? value : undefined; };

  return (a: SortablePhoto, b: SortablePhoto): number => (
    field === 'location' ? compare(locationKey(a.location || '') || undefined, locationKey(b.location || '') || undefined, collator.compare)
      : field === 'upload' ? compare(a.uploadDate || undefined, b.uploadDate || undefined, byNumber)
        : compare(dateOf(a), dateOf(b), byNumber)
  ) || comparePhotoDates(a, b);
};

// The choice is kept per device, like the theme and the tree view.
const STORAGE_KEY = 'ftb-photo-sort';

export const parsePhotoSort = (stored: string | null): PhotoSort => {
  try {
    const { field, direction } = JSON.parse(stored || '');
    if (PHOTO_SORT_FIELDS.includes(field) && (direction === 'asc' || direction === 'desc')) return { field, direction };
  } catch { /* nothing usable stored */ }
  return defaultPhotoSort;
};
export const loadPhotoSort = (): PhotoSort => {
  try { return parsePhotoSort(localStorage.getItem(STORAGE_KEY)); } catch { return defaultPhotoSort; }
};
export const savePhotoSort = (sort: PhotoSort) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(sort)); } catch { /* storage full or blocked */ }
};
