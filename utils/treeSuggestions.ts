import type { FamilyTreeData, FamilyTreeSuggestion, FamilyTreeSuggestionDetails, FamilyTreeSuggestions, Language } from '../types';
import { addFamilyMember, getPersonLocations, updateFamilyMember, FamilyTreeError, type FamilyTreePersonDetails } from './familyTree';
import { getPersonNameParts, normalizePersonName, personLabel, personNameKey } from './people';
import { formatPartialDate, isPartialDate } from './partialDates';

export const emptyTreeSuggestions = (): FamilyTreeSuggestions => ({ suggestions: [] });

const RELATIONS = ['parent', 'spouse', 'child'] as const;
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const cleanDetails = (value: unknown): FamilyTreeSuggestionDetails | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const details: FamilyTreeSuggestionDetails = {};
  if (isPartialDate(raw.birthDate)) details.birthDate = raw.birthDate;
  if (isPartialDate(raw.deathDate)) details.deathDate = raw.deathDate;
  if (Array.isArray(raw.locations)) {
    const locations = raw.locations.filter(isText).map(location => location.trim());
    if (locations.length) details.locations = [...new Set(locations)];
  }
  if (isText(raw.maidenName)) details.maidenName = normalizePersonName(raw.maidenName);
  if (raw.relationshipGender === 'male' || raw.relationshipGender === 'female') details.relationshipGender = raw.relationshipGender;
  return Object.keys(details).length ? details : undefined;
};

/** Lenient: a malformed entry is dropped instead of hiding the others. */
export const validateTreeSuggestions = (value: unknown): FamilyTreeSuggestions => {
  const list = (value as Partial<FamilyTreeSuggestions> | null)?.suggestions;
  if (!Array.isArray(list)) return emptyTreeSuggestions();
  const seen = new Set<string>();
  const suggestions: FamilyTreeSuggestion[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || !isText(item.id) || seen.has(item.id) || !isText(item.personId)) continue;
    const details = cleanDetails(item.details);
    const base = {
      id: item.id, personId: item.personId, createdAt: isText(item.createdAt) ? item.createdAt : new Date(0).toISOString(),
      ...(details ? { details } : {}),
      ...(isText(item.reason) ? { reason: item.reason.trim() } : {}),
      ...(isText(item.suggestedBy) ? { suggestedBy: item.suggestedBy.trim() } : {}),
      ...(Array.isArray(item.sourcePhotoIds) ? { sourcePhotoIds: item.sourcePhotoIds.filter(isText) } : {}),
    };
    if (item.kind === 'relative' && RELATIONS.includes(item.relation as typeof RELATIONS[number]) && isText(item.name)) {
      suggestions.push({ ...base, kind: 'relative', relation: item.relation, name: normalizePersonName(item.name), ...(isText(item.relativeId) ? { relativeId: item.relativeId } : {}) });
    } else if (item.kind === 'details' && details) {
      suggestions.push({ ...base, kind: 'details' });
    } else continue;
    seen.add(item.id);
  }
  return { suggestions };
};

/** Values in `details` that would replace something already in the tree (these are refused). */
export const conflictingDetails = (tree: FamilyTreeData, personId: string, details: FamilyTreeSuggestionDetails = {}): string[] => {
  const person = tree.people.find(candidate => candidate.id === personId);
  if (!person) return [];
  const conflicts: string[] = [];
  for (const field of ['birthDate', 'deathDate', 'relationshipGender'] as const) {
    if (details[field] && person[field] && details[field] !== person[field]) conflicts.push(field);
  }
  if (details.maidenName && person.maidenName && personNameKey(details.maidenName) !== personNameKey(person.maidenName)) conflicts.push('maidenName');
  return conflicts;
};

/** Fills empty details only; adds places to the existing ones. */
const fillDetails = (tree: FamilyTreeData, personId: string, details: FamilyTreeSuggestionDetails): FamilyTreeData => {
  const person = tree.people.find(candidate => candidate.id === personId);
  if (!person) throw new FamilyTreeError('invalidTarget');
  const parts = getPersonNameParts(person);
  const next: FamilyTreePersonDetails = {
    firstName: parts.firstName, lastName: parts.lastName,
    locations: [...new Set([...getPersonLocations(person), ...(details.locations || [])])],
  };
  const birthDate = person.birthDate || details.birthDate;
  const deathDate = person.deathDate || details.deathDate;
  const relationshipGender = person.relationshipGender || details.relationshipGender;
  const maidenName = person.maidenName !== undefined ? person.maidenName : details.maidenName;
  if (birthDate) next.birthDate = birthDate;
  if (deathDate) next.deathDate = deathDate;
  if (relationshipGender) next.relationshipGender = relationshipGender;
  if (maidenName !== undefined) next.maidenName = maidenName;
  if (person.descriptionName) next.descriptionName = person.descriptionName;
  return updateFamilyMember(tree, personId, next);
};

/** The person already in the tree that a suggested relative means, if any. */
const suggestedRelative = (tree: FamilyTreeData, suggestion: FamilyTreeSuggestion) => suggestion.kind !== 'relative' ? undefined
  : tree.people.find(person => suggestion.relativeId ? person.id === suggestion.relativeId : personNameKey(person.name) === personNameKey(suggestion.name || ''));

/** The tree after confirming a suggestion. Throws FamilyTreeError when it no longer fits the tree. */
export const applyTreeSuggestion = (tree: FamilyTreeData, suggestion: FamilyTreeSuggestion): FamilyTreeData => {
  if (!tree.people.some(person => person.id === suggestion.personId)) throw new FamilyTreeError('invalidTarget');
  if (suggestion.kind === 'details') return fillDetails(tree, suggestion.personId, suggestion.details || {});
  if (!suggestion.name || !suggestion.relation) throw new FamilyTreeError('invalidName');
  let next = addFamilyMember(tree, suggestion.name, { type: suggestion.relation, personId: suggestion.personId }, { personId: suggestion.relativeId });
  if (suggestion.details) {
    const added = suggestedRelative(next, suggestion);
    if (added) next = fillDetails(next, added.id, suggestion.details);
  }
  return next;
};

/** Error code when the suggestion cannot be applied to this tree, otherwise null. */
export const treeSuggestionProblem = (tree: FamilyTreeData, suggestion: FamilyTreeSuggestion): string | null => {
  try { applyTreeSuggestion(tree, suggestion); return null; }
  catch (error) { return (error as FamilyTreeError).code || 'invalidTree'; }
};

const words = {
  en: {
    parent: 'parent', spouse: 'spouse', child: 'child', born: 'born', died: 'died', places: 'places', maidenName: 'maiden name',
    male: 'male', female: 'female',
    relative: (name: string, relation: string, anchor: string, existing: boolean) => `Add ${name}${existing ? ' (already in the tree)' : ''} as ${relation} of ${anchor}`,
    details: (anchor: string) => `Complete the details of ${anchor}`,
  },
  sk: {
    parent: 'rodič', spouse: 'partner / partnerka', child: 'dieťa', born: 'narodenie', died: 'úmrtie', places: 'miesta', maidenName: 'rodné priezvisko',
    male: 'muž', female: 'žena',
    relative: (name: string, relation: string, anchor: string, existing: boolean) => `Pridať: ${name}${existing ? ' (už je v rodokmeni)' : ''} – ${relation} osoby ${anchor}`,
    details: (anchor: string) => `Doplniť údaje: ${anchor}`,
  },
};

export const describeTreeSuggestion = (tree: FamilyTreeData, suggestion: FamilyTreeSuggestion, language: Language) => {
  const w = words[language];
  const target = tree.people.find(person => person.id === suggestion.personId);
  const anchor = target ? personLabel(target) : '?';
  const existing = suggestedRelative(tree, suggestion);
  const title = suggestion.kind === 'relative'
    ? w.relative(existing ? personLabel(existing) : suggestion.name || '?', w[suggestion.relation || 'child'], anchor, Boolean(existing))
    : w.details(anchor);
  const details = suggestion.details || {};
  const facts = [
    details.birthDate && `${w.born}: ${formatPartialDate(details.birthDate, language)}`,
    details.deathDate && `${w.died}: ${formatPartialDate(details.deathDate, language)}`,
    details.maidenName && `${w.maidenName}: ${details.maidenName}`,
    details.locations?.length && `${w.places}: ${details.locations.join(', ')}`,
    details.relationshipGender && w[details.relationshipGender],
  ].filter(Boolean) as string[];
  return { title, facts };
};
