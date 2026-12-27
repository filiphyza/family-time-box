// Corrections that relatives suggest. firebase/firestore.rules checks the same shape.
import type { ArchiveDocument, FamilyTreeData, FamilyTreePerson, Photo } from '../types';
import { updateFamilyMember } from './familyTree';
import { isPartialDate } from './partialDates';
import { addPhotoPerson } from './personDirectory';
import { withPhotoDetail } from './photoDetails';

export type SuggestionField = 'date' | 'location' | 'description' | 'person' | 'name' | 'birthDate' | 'deathDate' | 'other';
export type SuggestionKind = 'photo' | 'document' | 'person';
export interface FamilySuggestion {
  id: string; kind: SuggestionKind; targetId: string; field: SuggestionField;
  value: string; personId?: string; reason?: string; by: string; byPersonId: string; createdAt: number;
  status: 'waiting' | 'confirmed' | 'dismissed'; decidedBy?: string; decidedAt?: number;
}
export type SuggestionDraft = Pick<FamilySuggestion, 'id' | 'kind' | 'targetId' | 'field' | 'value' | 'personId' | 'reason'>;

/** `other` is a message: confirming it changes nothing by itself. */
export const FIELDS_OF: Record<SuggestionKind, readonly SuggestionField[]> = {
  photo: ['date', 'location', 'description', 'person', 'other'],
  document: ['date', 'location', 'description', 'other'],
  person: ['name', 'birthDate', 'deathDate', 'other'],
};
const DATES: readonly SuggestionField[] = ['date', 'birthDate', 'deathDate'];
export const isDateField = (field: SuggestionField): boolean => DATES.includes(field);

/** null when the record is no suggestion that could be shown or used. */
export const parseFamilySuggestion = (value: unknown): FamilySuggestion | null => {
  const record = (value && typeof value === 'object' ? value : {}) as FamilySuggestion;
  const { id, kind, targetId, field, value: proposed, by, byPersonId, createdAt, status, personId, reason, decidedBy, decidedAt } = record;
  const texts = [id, targetId, proposed, by, byPersonId].every(text => typeof text === 'string' && text);
  if (!texts || !Object.hasOwn(FIELDS_OF, kind) || !FIELDS_OF[kind].includes(field) || isDateField(field) && !isPartialDate(proposed)) return null;
  if (!['waiting', 'confirmed', 'dismissed'].includes(status)) return null;
  return { id, kind, targetId, field, value: proposed, by, byPersonId, createdAt: Number(createdAt) || 0, status,
    ...(typeof personId === 'string' && personId ? { personId } : {}), ...(typeof reason === 'string' && reason ? { reason } : {}),
    ...(typeof decidedBy === 'string' ? { decidedBy } : {}), ...(typeof decidedAt === 'number' ? { decidedAt } : {}) };
};

export const applyToPhoto = (photo: Photo, { field, value, personId }: FamilySuggestion): Photo => {
  if (field === 'person') return personId && photo.personIds?.includes(personId) ? photo : addPhotoPerson(photo, { name: value, ...(personId ? { personId } : {}) });
  if (field === 'description') {
    const { description: _, ...aiMetadata } = photo.aiMetadata ?? {};
    return { ...photo, description: value, ...(photo.aiMetadata ? { aiMetadata } : {}) };
  }
  if (field !== 'date' && field !== 'location') return photo;
  const next = withPhotoDetail(photo, field === 'date' ? 'dateOfPhoto' : 'location', value);
  return next.unconfirmed?.[field] ? { ...next, unconfirmed: { ...next.unconfirmed, [field]: false } } : next;
};

export const applyToDocument = (document: ArchiveDocument, { field, value }: FamilySuggestion): ArchiveDocument => {
  if (field === 'description') return { ...document, description: value };
  if (field !== 'date' && field !== 'location') return document;
  return { ...document, [field]: value, ...(document.unconfirmed?.[field] ? { unconfirmed: { ...document.unconfirmed, [field]: false } } : {}) };
};

/** Fails like an edit by hand when the value does not fit, for example a birth after the death. */
export const applyToPerson = (tree: FamilyTreeData, { targetId, field, value }: FamilySuggestion): FamilyTreeData => {
  if (field !== 'name' && field !== 'birthDate' && field !== 'deathDate') return tree;
  const { name, birthDate, deathDate, living, relationshipGender } = tree.people.find(person => person.id === targetId) ?? {} as FamilyTreePerson;
  // What is left out here stays as it is, except for the dates and the gender.
  return updateFamilyMember(tree, targetId, { name, birthDate, deathDate, living, relationshipGender, [field]: value });
};

/** What the suggestion is about was deleted meanwhile. */
export class TargetGone extends Error {}
