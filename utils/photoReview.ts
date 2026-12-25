import type { Photo } from '../types';
import { isAiMetadata, isAiPerson } from '../components/AiSuggestionBadge';
import { isUnconfirmedPerson, resolvePhotoPeople, type PeopleIndex, type PhotoPerson } from './personDirectory';

/** Something on a photo that waits for a yes: a pending AI suggestion, or a detail the family marked as unconfirmed. */
export type ReviewItem = { source: 'ai' | 'family' } & (
  | { field: 'dateOfPhoto' | 'location' | 'description' }
  | { field: 'person'; person: PhotoPerson }
);

/** Marks without a value, or for someone no longer on the photo, are left out: there is nothing to confirm. */
export const reviewItems = (photo: Photo, index: PeopleIndex): ReviewItem[] => {
  const items: ReviewItem[] = [];
  for (const field of ['dateOfPhoto', 'location'] as const) {
    if (isAiMetadata(photo, field)) items.push({ field, source: 'ai' });
    else if (photo[field]?.trim() && photo.unconfirmed?.[field === 'dateOfPhoto' ? 'date' : 'location']) items.push({ field, source: 'family' });
  }
  for (const person of resolvePhotoPeople(photo, index)) {
    if (isAiPerson(photo, person, index)) items.push({ field: 'person', person, source: 'ai' });
    else if (isUnconfirmedPerson(photo, person)) items.push({ field: 'person', person, source: 'family' });
  }
  if (isAiMetadata(photo, 'description')) items.push({ field: 'description', source: 'ai' });
  return items;
};

/** What can be reviewed on its own. The family's marks have no description. */
export const REVIEW_TYPES = {
  ai: ['ai:dateOfPhoto', 'ai:location', 'ai:person', 'ai:description'],
  family: ['family:dateOfPhoto', 'family:location', 'family:person'],
} as const;
export type ReviewSource = keyof typeof REVIEW_TYPES;
export type ReviewType = typeof REVIEW_TYPES[ReviewSource][number];
export const ALL_REVIEW_TYPES: readonly ReviewType[] = [...REVIEW_TYPES.ai, ...REVIEW_TYPES.family];
export const reviewType = (item: ReviewItem) => `${item.source}:${item.field}` as ReviewType;

export const needsReview = (photo: Photo, index: PeopleIndex, types: readonly ReviewType[]) =>
  reviewItems(photo, index).some(item => types.includes(reviewType(item)));

// The choice is kept per device. What is left out is stored, so a type added later is reviewed.
const STORAGE_KEY = 'ftb-review-left-out';
export const loadReviewTypes = (): readonly ReviewType[] => {
  try {
    const leftOut = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (Array.isArray(leftOut)) return ALL_REVIEW_TYPES.filter(type => !leftOut.includes(type));
  } catch { /* nothing usable stored */ }
  return ALL_REVIEW_TYPES;
};
export const saveReviewTypes = (types: readonly ReviewType[]) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(ALL_REVIEW_TYPES.filter(type => !types.includes(type)))); } catch { /* storage full or blocked */ }
};
