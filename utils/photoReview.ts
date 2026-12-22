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
export const needsReview = (photo: Photo, index: PeopleIndex) => reviewItems(photo, index).length > 0;
