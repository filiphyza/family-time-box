// Corrections that relatives suggest. firebase/firestore.rules checks the same shape.
import type { ArchiveDocument, FamilyTreeData, FamilyTreePerson, Photo } from '../types';
import { updateFamilyMember } from './familyTree';
import { isPartialDate } from './partialDates';
import { isAiMetadata } from './aiMetadata';
import { addPhotoPerson, choiceKey, nameKey, resolveFaceTag, resolvePhotoPeople, setUnconfirmedPerson, type PeopleIndex } from './personDirectory';
import { withPhotoDetail } from './photoDetails';

export type SuggestionField = 'date' | 'location' | 'description' | 'person' | 'name' | 'birthDate' | 'deathDate' | 'other';
export type SuggestionKind = 'photo' | 'document' | 'person';
export interface FamilySuggestion {
  id: string; kind: SuggestionKind; targetId: string; field: SuggestionField;
  value: string; personId?: string; reason?: string; unsure?: true; by: string; byPersonId: string; createdAt: number;
  status: 'waiting' | 'confirmed' | 'dismissed'; decidedBy?: string; decidedAt?: number;
}
export type SuggestionDraft = Pick<FamilySuggestion, 'id' | 'kind' | 'targetId' | 'field' | 'value' | 'personId' | 'reason' | 'unsure'>;

/** `other` is a message: confirming it changes nothing by itself. */
export const FIELDS_OF: Record<SuggestionKind, readonly SuggestionField[]> = {
  photo: ['date', 'location', 'description', 'person', 'other'],
  document: ['date', 'location', 'description', 'other'],
  person: ['name', 'birthDate', 'deathDate', 'other'],
};
const DATES: readonly SuggestionField[] = ['date', 'birthDate', 'deathDate'];
export const isDateField = (field: SuggestionField): boolean => DATES.includes(field);

/** Where a relative can say that they are not sure: what can be marked as unconfirmed. */
export const MAY_BE_UNSURE: readonly SuggestionField[] = ['date', 'location', 'person'];

/** null when the record is no suggestion that could be shown or used. */
export const parseFamilySuggestion = (value: unknown): FamilySuggestion | null => {
  const record = (value && typeof value === 'object' ? value : {}) as FamilySuggestion;
  const { id, kind, targetId, field, value: proposed, by, byPersonId, createdAt, status, personId, reason, unsure, decidedBy, decidedAt } = record;
  const texts = [id, targetId, proposed, by, byPersonId].every(text => typeof text === 'string' && text);
  if (!texts || !Object.hasOwn(FIELDS_OF, kind) || !FIELDS_OF[kind].includes(field) || isDateField(field) && !isPartialDate(proposed)) return null;
  if (!['waiting', 'confirmed', 'dismissed'].includes(status)) return null;
  return { id, kind, targetId, field, value: proposed, by, byPersonId, createdAt: Number(createdAt) || 0, status,
    ...(typeof personId === 'string' && personId ? { personId } : {}), ...(typeof reason === 'string' && reason ? { reason } : {}),
    ...(unsure === true && MAY_BE_UNSURE.includes(field) ? { unsure } : {}),
    ...(typeof decidedBy === 'string' ? { decidedBy } : {}), ...(typeof decidedAt === 'number' ? { decidedAt } : {}) };
};

/** An unsure suggestion leaves the value marked as unconfirmed, unless the one who accepts it is `certain`. */
export const applyToPhoto = (photo: Photo, { field, value, personId, unsure }: FamilySuggestion, { certain = false, index = { byId: new Map(), byName: new Map() } }: { certain?: boolean; index?: PeopleIndex } = {}): Photo => {
  const unconfirmed = Boolean(unsure && !certain);
  if (field === 'person') {
    const person = { name: value, ...(personId ? { personId } : {}) };
    const next = personId && photo.personIds?.includes(personId) ? photo : addPhotoPerson(photo, person);
    // Whom the family named on the photo already is not made unsure. Someone who is there only as the AI's suggestion is.
    const onlySuggested = (key: string) => (photo.faceTags || []).some(tag => tag.aiSuggested && tag.aiAddedPerson && resolveFaceTag(tag, photo, index).key === key);
    const named = resolvePhotoPeople(photo, index).some(({ key, name }) => !onlySuggested(key) && (personId && index.byId.has(personId) ? key === choiceKey(person) : nameKey(name) === nameKey(value)));
    return unconfirmed && named ? next : setUnconfirmedPerson(next, person, unconfirmed);
  }
  if (field === 'description') {
    const { description: _, ...aiMetadata } = photo.aiMetadata ?? {};
    return { ...photo, description: value, ...(photo.aiMetadata ? { aiMetadata } : {}) };
  }
  if (field !== 'date' && field !== 'location') return photo;
  const detail = field === 'date' ? 'dateOfPhoto' : 'location';
  if (unconfirmed && photo[detail] === value && !isAiMetadata(photo, detail)) return photo; // the family has entered the same, as sure as it is
  const next = withPhotoDetail(photo, detail, value);
  return Boolean(next.unconfirmed?.[field]) === unconfirmed ? next : { ...next, unconfirmed: { ...next.unconfirmed, [field]: unconfirmed } };
};

export const applyToDocument = (document: ArchiveDocument, { field, value, unsure }: FamilySuggestion, certain = false): ArchiveDocument => {
  if (field === 'description') return { ...document, description: value };
  if (field !== 'date' && field !== 'location') return document;
  const unconfirmed = Boolean(unsure && !certain);
  if (unconfirmed && document[field] === value) return document;
  return { ...document, [field]: value, ...(Boolean(document.unconfirmed?.[field]) === unconfirmed ? {} : { unconfirmed: { ...document.unconfirmed, [field]: unconfirmed } }) };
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
