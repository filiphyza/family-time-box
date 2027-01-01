import type { Photo } from '../types';
import { isAiMetadata, isAiPerson } from '../components/AiSuggestionBadge';
import { isUnconfirmedPerson, resolveFaceTag, resolvePhotoPeople, type PeopleIndex, type PhotoPerson } from './personDirectory';
import type { FamilySuggestion } from './familySuggestions';
import type { SeriesSuggester, SeriesSuggestion } from './seriesSuggestions';
import { faceAt, faceCenter, type FaceSuggester, type RecognizedFace } from './recognizedFaces';

/** The waiting suggestions of relatives for a photo; undefined where there are no relatives. */
export type SuggestedFor = ((photo: Photo) => FamilySuggestion[]) | undefined;

/** Something on a photo that waits for a yes: a relative's or an AI's suggestion, or a detail the family marked as unconfirmed. */
export type ReviewItem = { source: 'relative' | 'ai' | 'family' } & (
  | { field: 'suggestion'; suggestion: FamilySuggestion }
  | { field: 'dateOfPhoto' | 'location' | 'description' }
  | { field: 'person'; person: PhotoPerson }
  | ({ field: 'face' } & RecognizedFace) // looks like someone, but has no tag
  | { field: 'series'; offer: SeriesSuggestion }
);

/** Marks without a value, or for someone no longer on the photo, are left out: there is nothing to confirm. */
export const reviewItems = (photo: Photo, index: PeopleIndex, recognized: FaceSuggester, suggested: SuggestedFor, seriesFor: SeriesSuggester): ReviewItem[] => {
  const items: ReviewItem[] = (suggested?.(photo) ?? []).map(suggestion => ({ field: 'suggestion', source: 'relative', suggestion }));
  for (const field of ['dateOfPhoto', 'location'] as const) {
    if (isAiMetadata(photo, field)) items.push({ field, source: 'ai' });
    else if (photo[field]?.trim() && photo.unconfirmed?.[field === 'dateOfPhoto' ? 'date' : 'location']) items.push({ field, source: 'family' });
  }
  for (const person of resolvePhotoPeople(photo, index)) {
    if (isAiPerson(photo, person, index)) items.push({ field: 'person', person, source: 'ai' });
    else if (isUnconfirmedPerson(photo, person)) items.push({ field: 'person', person, source: 'family' });
  }
  for (const face of recognized(photo)) items.push({ field: 'face', source: 'ai', ...face });
  for (const offer of seriesFor(photo)) items.push({ field: 'series', source: 'ai', offer });
  if (isAiMetadata(photo, 'description')) items.push({ field: 'description', source: 'ai' });
  return items;
};

const markOf = (photo: Photo, item: ReviewItem) => `${photo.id}:${item.field === 'person' ? item.person.key : item.field}`;
/** What the family is unsure about when a review starts. */
export const familyMarks = (photos: Photo[], index: PeopleIndex): ReadonlySet<string> =>
  new Set(photos.flatMap(photo => reviewItems(photo, index, () => [], undefined, () => []).filter(item => item.source === 'family').map(item => markOf(photo, item))));
/** After a relative's unsure value replaced one: its mark is a new one. */
export const withoutMark = (marks: ReadonlySet<string> | undefined, photoId: string, field: 'dateOfPhoto' | 'location') => marks && new Set([...marks].filter(mark => mark !== `${photoId}:${field}`));
/** Without what was only marked during this review, such as a suggestion confirmed as unsure: that waits for the next one. */
export const withoutNewMarks = (photo: Photo, items: ReviewItem[], marks?: ReadonlySet<string>) =>
  marks ? items.filter(item => item.source !== 'family' || marks.has(markOf(photo, item))) : items;

/** Where on the photo the face of a review item is; undefined for other details, and for people whose face nobody marked. */
export const reviewFace = (photo: Photo, item: ReviewItem, index: PeopleIndex) => {
  if (item.field === 'face') return { ...faceCenter(item.face), face: item.face };
  if (item.field !== 'person') return undefined;
  const tags = (photo.faceTags || []).filter(tag => resolveFaceTag(tag, photo, index).key === item.person.key);
  const tag = item.source === 'ai' ? tags.find(tag => tag.aiSuggested) : tags[0];
  if (!tag) return undefined;
  const face = faceAt(photo, tag);
  return face ? { ...faceCenter(face), face } : { x: tag.x, y: tag.y };
};

/** What can be reviewed on its own. The family's marks have no description. */
export const REVIEW_TYPES = {
  relative: ['relative:suggestion'],
  ai: ['ai:dateOfPhoto', 'ai:location', 'ai:person', 'ai:face', 'ai:series', 'ai:description'],
  family: ['family:dateOfPhoto', 'family:location', 'family:person'],
} as const;
export type ReviewSource = keyof typeof REVIEW_TYPES;
export type ReviewType = typeof REVIEW_TYPES[ReviewSource][number];
export const ALL_REVIEW_TYPES: readonly ReviewType[] = [...REVIEW_TYPES.relative, ...REVIEW_TYPES.ai, ...REVIEW_TYPES.family];
export const reviewType = (item: ReviewItem) => `${item.source}:${item.field}` as ReviewType;

export const needsReview = (photo: Photo, index: PeopleIndex, types: readonly ReviewType[], recognized: FaceSuggester, suggested: SuggestedFor, seriesFor: SeriesSuggester, marks?: ReadonlySet<string>) =>
  withoutNewMarks(photo, reviewItems(photo, index, recognized, suggested, seriesFor), marks).some(item => types.includes(reviewType(item)));

// The choice is kept per device. What is left out is stored, so a type added later is reviewed.
const STORAGE_KEY = 'ftb-review-left-out-3';
/** Choices saved before a type was added, newest first. */
const OLD_STORAGE: { key: string; added: ReviewType[] }[] = [
  { key: 'ftb-review-left-out-2', added: ['ai:series'] }, { key: 'ftb-review-left-out', added: ['ai:series', 'ai:face'] },
];
export const loadReviewTypes = (): readonly ReviewType[] => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY), old = stored === null ? OLD_STORAGE.find(({ key }) => localStorage.getItem(key) !== null) : undefined;
    const leftOut = JSON.parse(stored ?? (old && localStorage.getItem(old.key)) ?? '[]');
    // Someone who left out everything from the AI does not want what was added either.
    if (old && Array.isArray(leftOut) && REVIEW_TYPES.ai.every(type => old.added.includes(type) || leftOut.includes(type))) leftOut.push(...old.added);
    if (Array.isArray(leftOut)) return ALL_REVIEW_TYPES.filter(type => !leftOut.includes(type));
  } catch { /* nothing usable stored */ }
  return ALL_REVIEW_TYPES;
};
export const saveReviewTypes = (types: readonly ReviewType[]) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(ALL_REVIEW_TYPES.filter(type => !types.includes(type)))); } catch { /* storage full or blocked */ }
};
