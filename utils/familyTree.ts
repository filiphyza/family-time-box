import type { FamilyTreeArchive, FamilyTreeData, FamilyTreeFamily } from '../types';
import { normalizePersonName, personNameKey, composePersonName, getPersonNameParts, getFamilyMaidenNames } from './people';
import { isPartialDate, datesInOrder } from './partialDates';

export type FamilyTreeErrorCode = 'invalidName' | 'invalidTarget' | 'duplicateRelation' | 'parentLimit' | 'spouseLimit' | 'parentHasPartner' | 'sharedChildren' | 'cycle' | 'parentConflict' | 'generationConflict' | 'invalidTree' | 'duplicateName' | 'ambiguousName' | 'invalidDate' | 'dateOrder' | 'hasChildren' | 'hasAccess' | 'notLoaded' | 'documentsUnread' | 'namesNotRestored'
  | 'changedElsewhere' | 'goneElsewhere' | 'startedElsewhere' | 'suggestionHandled';

const messages: Record<FamilyTreeErrorCode, string> = {
  invalidName: 'Enter a person name.',
  duplicateName: 'Another person already has this name, maiden name and date of birth.',
  ambiguousName: 'Several people in the family tree have this name.',
  invalidDate: 'Enter a valid date at the selected precision.',
  dateOrder: 'The date of death cannot be before the date of birth.',
  hasChildren: 'People with children cannot be deleted.',
  hasAccess: 'This person has access to the archive.',
  invalidTarget: 'This person or couple is no longer in the family tree.',
  duplicateRelation: 'This person already has that relationship in the tree.',
  parentLimit: 'This person already has two parents.',
  spouseLimit: 'This person already has a spouse in the tree.',
  parentHasPartner: 'This person already has a partner in the tree, and a couple shares its children.',
  sharedChildren: 'Both already have children, who would become children of both.',
  cycle: 'A person cannot be their own ancestor or marry their ancestor.',
  parentConflict: 'This person already belongs to another pair of parents.',
  generationConflict: 'This relationship would place a person in conflicting generations.',
  notLoaded: 'The family tree file was missing when the archive was opened and is there now. Nothing was saved.',
  documentsUnread: 'The documents could not be read, so the names in them could not be changed. Nothing was saved.',
  namesNotRestored: 'The family tree could not be saved, and some names on photos or in documents could not be changed back.',
  changedElsewhere: 'The family tree was changed elsewhere and this change no longer fits it. Nothing was saved.',
  goneElsewhere: 'Someone this change is about was removed from the family tree elsewhere. Nothing was saved.',
  startedElsewhere: 'The family tree was started elsewhere. Nothing was saved.',
  suggestionHandled: 'This suggestion was already confirmed or dismissed elsewhere.',
  invalidTree: 'The saved family tree could not be read. Your existing data has been preserved.',
};

export class FamilyTreeError extends Error {
  /** What the archive has instead, when a save was refused. */
  stored?: Partial<FamilyTreeArchive>;
  constructor(public readonly code: FamilyTreeErrorCode) {
    super(messages[code]);
    this.name = 'FamilyTreeError';
  }
}

export interface FamilyTreeRelation {
  type: 'self' | 'parent' | 'spouse' | 'child';
  personId?: string;
  familyId?: string;
}

export const getPersonLocations = (person: { locations?: string[]; location?: string }): string[] =>
  [...new Set((person.locations ?? (person.location ? [person.location] : [])).map(location => location.trim()).filter(Boolean))];

export const emptyFamilyTree = (): FamilyTreeData => ({ rootId: null, people: [], families: [] });
/** Why the archive refused to save a tree, if that has a text of its own. */
export const saveRefusal = (error: unknown) => error instanceof FamilyTreeError && error.code !== 'invalidTree' ? error.code : null;

const fail = (code: FamilyTreeErrorCode): never => { throw new FamilyTreeError(code); };
const makeId = () => globalThis.crypto?.randomUUID?.() || `tree-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

// Checking a common generation assignment also detects an ancestor being used as a spouse.
const validateGenerations = (tree: FamilyTreeData) => {
  const edges = new Map(tree.people.map(person => [person.id, [] as { id: string; delta: number }[]]));
  const link = (from: string, to: string, delta: number) => {
    edges.get(from)!.push({ id: to, delta });
    edges.get(to)!.push({ id: from, delta: -delta });
  };
  for (const family of tree.families) {
    if (family.parentIds.length === 2) link(family.parentIds[0], family.parentIds[1], 0);
    for (const childId of family.childIds) for (const parentId of family.parentIds) link(parentId, childId, 1);
  }
  const levels = new Map<string, number>();
  for (const person of tree.people) {
    if (levels.has(person.id)) continue;
    levels.set(person.id, 0);
    const queue = [person.id];
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      for (const edge of edges.get(id)!) {
        const level = levels.get(id)! + edge.delta;
        if (levels.has(edge.id)) { if (levels.get(edge.id) !== level) fail('generationConflict'); }
        else { levels.set(edge.id, level); queue.push(edge.id); }
      }
    }
  }
};

const assertRelationships = (tree: FamilyTreeData) => {
  const children = new Set<string>();
  const parents = new Set<string>();
  const descendants = new Map(tree.people.map(person => [person.id, [] as string[]]));
  for (const family of tree.families) {
    for (const id of family.childIds) {
      if (children.has(id)) fail('parentConflict');
      children.add(id);
    }
    for (const id of family.parentIds) {
      if (parents.has(id)) fail('spouseLimit');
      parents.add(id);
      descendants.get(id)!.push(...family.childIds);
      if (family.childIds.includes(id)) fail('cycle');
    }
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) fail('cycle');
    if (done.has(id)) return;
    visiting.add(id);
    for (const child of descendants.get(id)!) visit(child);
    visiting.delete(id); done.add(id);
  };
  for (const person of tree.people) visit(person.id);
  validateGenerations(tree);
};

// Never treat malformed saved data as an empty tree: that could overwrite a real archive.
export const validateFamilyTree = (value: unknown): FamilyTreeData => {
  try {
    if (!value || typeof value !== 'object') fail('invalidTree');
    const tree = value as FamilyTreeData;
    if (!Array.isArray(tree.people) || !Array.isArray(tree.families)) fail('invalidTree');
    const ids = new Set<string>();
    for (const person of tree.people) {
      if (!person || typeof person.id !== 'string' || !person.id || typeof person.name !== 'string' || !normalizePersonName(person.name) || ids.has(person.id)) fail('invalidTree');
      if (person.firstName !== undefined || person.lastName !== undefined) {
        if (typeof person.firstName !== 'string' || !normalizePersonName(person.firstName) || typeof person.lastName !== 'string' || composePersonName(person.firstName, person.lastName) !== normalizePersonName(person.name)) fail('invalidTree');
      }
      if (person.maidenName !== undefined && typeof person.maidenName !== 'string') fail('invalidTree');
      if (person.descriptionName !== undefined && typeof person.descriptionName !== 'string') fail('invalidTree');
      if (person.location !== undefined && typeof person.location !== 'string') fail('invalidTree');
      if (person.locations !== undefined && (!Array.isArray(person.locations) || person.locations.some(location => typeof location !== 'string'))) fail('invalidTree');
      if (person.relationshipGender !== undefined && person.relationshipGender !== 'male' && person.relationshipGender !== 'female') fail('invalidTree');
      if (person.living !== undefined && typeof person.living !== 'boolean') fail('invalidTree');
      if (person.avatarPhotoId !== undefined && (typeof person.avatarPhotoId !== 'string' || !person.avatarPhotoId.trim())) fail('invalidTree');
      if (person.avatarCrop !== undefined) {
        const crop = person.avatarCrop;
        if (!person.avatarPhotoId || !crop || !Number.isFinite(crop.x) || !Number.isFinite(crop.y) || !Number.isFinite(crop.zoom) || crop.x < 0 || crop.x > 100 || crop.y < 0 || crop.y > 100 || crop.zoom < 1 || crop.zoom > 20) fail('invalidTree');
      }
      if ((person.birthDate !== undefined && !isPartialDate(person.birthDate)) || (person.deathDate !== undefined && !isPartialDate(person.deathDate)) || !datesInOrder(person.birthDate, person.deathDate)) fail('invalidTree');
      ids.add(person.id);
    }
    // Deleting the starting person asks the user to choose themselves again, preserving relatives.
    if (tree.rootId !== null && (typeof tree.rootId !== 'string' || !ids.has(tree.rootId))) fail('invalidTree');
    if (!tree.people.length && (tree.rootId !== null || tree.families.length !== 0)) fail('invalidTree');
    const familyIds = new Set<string>();
    for (const family of tree.families) {
      if (!family || typeof family.id !== 'string' || !family.id || familyIds.has(family.id) || !Array.isArray(family.parentIds) || !Array.isArray(family.childIds) || family.parentIds.length < 1 || family.parentIds.length > 2) fail('invalidTree');
      familyIds.add(family.id);
      const members = [...family.parentIds, ...family.childIds];
      if (new Set(members).size !== members.length || members.some(id => typeof id !== 'string' || !ids.has(id))) fail('invalidTree');
    }
    assertRelationships(tree);
    return { rootId: tree.rootId, people: tree.people.map(person => {
      const normalized = { ...person, name: normalizePersonName(person.name), ...(person.firstName !== undefined ? getPersonNameParts(person) : {}), ...(person.maidenName !== undefined ? { maidenName: normalizePersonName(person.maidenName) } : {}) };
      delete normalized.descriptionName;
      if (person.descriptionName && normalizePersonName(person.descriptionName)) normalized.descriptionName = normalizePersonName(person.descriptionName);
      if (!person.living || person.deathDate) delete normalized.living;
      delete normalized.location;
      delete normalized.locations;
      const locations = getPersonLocations(person);
      if (locations.length) normalized.locations = locations;
      return normalized;
    }), families: tree.families.map(family => ({ id: family.id, parentIds: [...family.parentIds], childIds: [...family.childIds] })) };
  } catch { return fail('invalidTree'); }
};

/** People may share a name; together with the maiden name and the date of birth it has to be unique. */
const identityOf = (tree: FamilyTreeData, maidenNames: ReturnType<typeof getFamilyMaidenNames>, personId: string): string => {
  const person = tree.people.find(item => item.id === personId)!;
  return [personNameKey(person.name), personNameKey(maidenNames.get(personId)!.value), person.birthDate || ''].join('|');
};
/** What tells a person apart from everyone else. */
export const personIdentity = (tree: FamilyTreeData, personId: string): string => identityOf(tree, getFamilyMaidenNames(tree), personId);
export const assertUnique = (tree: FamilyTreeData, personId: string) => {
  const maidenNames = getFamilyMaidenNames(tree);
  const identity = identityOf(tree, maidenNames, personId);
  if (tree.people.some(person => person.id !== personId && identityOf(tree, maidenNames, person.id) === identity)) fail('duplicateName');
};

export interface FamilyMemberChoice {
  personId?: string; // Someone already in the tree.
  createNew?: boolean; // A new person even if the name is already in the tree.
  birthDate?: string; // For a new person, to tell them apart from someone with the same name.
  maidenName?: string; // Likewise.
  newId?: string; // For a new person: an id chosen beforehand.
  shareChildren?: boolean; // The user agreed that the children of both become children of the couple.
}

/** Links someone to the tree. A name alone means the person who already has it, or a new person. */
export const addFamilyMember = (current: FamilyTreeData, value: string, relation: FamilyTreeRelation, choice: FamilyMemberChoice = {}): FamilyTreeData => {
  const name = normalizePersonName(value);
  if (!name) fail('invalidName');
  const tree = validateFamilyTree(current);
  if (relation.type === 'self' && tree.rootId !== null) fail('duplicateRelation');
  const existing = choice.createNew ? [] : tree.people.filter(candidate => choice.personId ? candidate.id === choice.personId : personNameKey(candidate.name) === personNameKey(name));
  if (choice.personId && !existing.length) fail('invalidTarget');
  if (existing.length > 1) fail('ambiguousName');
  let person = existing[0];
  const isNew = !person;
  if (!person) {
    if (choice.birthDate && !isPartialDate(choice.birthDate)) fail('invalidDate');
    if (choice.newId && tree.people.some(candidate => candidate.id === choice.newId)) fail('duplicateRelation');
    person = { id: choice.newId || makeId(), name, ...getPersonNameParts({ name }), ...(choice.birthDate ? { birthDate: choice.birthDate } : {}),
      ...(choice.maidenName ? { maidenName: normalizePersonName(choice.maidenName) } : {}) };
    tree.people.push(person);
  }
  if (relation.type === 'self') { tree.rootId = person.id; if (isNew) assertUnique(tree, person.id); return tree; }
  if (!tree.rootId || (relation.personId && !tree.people.some(candidate => candidate.id === relation.personId))) fail('invalidTarget');
  const targetId = relation.personId;
  const createFamily = (parentIds: string[], childIds: string[]): FamilyTreeFamily => {
    const family = { id: makeId(), parentIds, childIds }; tree.families.push(family); return family;
  };
  /** Two parents without a partner become a couple, which shares the children of both. */
  const join = (family: FamilyTreeFamily, other: FamilyTreeFamily) => {
    if (!choice.shareChildren) fail('sharedChildren');
    family.parentIds.push(...other.parentIds);
    family.childIds.push(...other.childIds);
    tree.families = tree.families.filter(candidate => candidate !== other);
  };
  if (relation.type === 'parent') {
    if (!targetId) fail('invalidTarget');
    if (person.id === targetId) fail('cycle');
    const ownParents = tree.families.find(family => family.childIds.includes(targetId));
    if (ownParents?.parentIds.includes(person.id)) fail('duplicateRelation');
    if (ownParents && ownParents.parentIds.length >= 2) fail('parentLimit');
    if (ownParents) {
      const otherFamily = tree.families.find(family => family.parentIds.includes(person!.id));
      if (!otherFamily) ownParents.parentIds.push(person.id);
      else if (otherFamily.parentIds.length >= 2) fail('parentHasPartner');
      else join(ownParents, otherFamily);
    }
    else {
      // Reusing a known parent also reuses their existing couple and siblings.
      const parentFamily = tree.families.find(family => family.parentIds.includes(person!.id));
      if (parentFamily) parentFamily.childIds.push(targetId);
      else createFamily([person.id], [targetId]);
    }
  } else if (relation.type === 'spouse') {
    if (!targetId) fail('invalidTarget');
    if (person.id === targetId) fail('cycle');
    const family = tree.families.find(candidate => candidate.parentIds.includes(targetId));
    if (family?.parentIds.includes(person.id)) fail('duplicateRelation');
    if (family && family.parentIds.length >= 2) fail('spouseLimit');
    const spouseFamily = tree.families.find(candidate => candidate.parentIds.includes(person!.id));
    if (spouseFamily) {
      if (spouseFamily.parentIds.length >= 2) fail('spouseLimit');
      if (family) join(family, spouseFamily);
      else spouseFamily.parentIds.push(targetId);
    } else if (family) family.parentIds.push(person.id);
    else createFamily([targetId, person.id], []);
  } else if (relation.type === 'child') {
    let family = relation.familyId ? tree.families.find(candidate => candidate.id === relation.familyId) : tree.families.find(candidate => candidate.parentIds.includes(targetId!));
    if (relation.familyId && !family) fail('invalidTarget');
    if (!family) { if (!targetId) fail('invalidTarget'); family = createFamily([targetId], []); }
    if (family.parentIds.includes(person.id)) fail('cycle');
    if (family.childIds.includes(person.id)) fail('duplicateRelation');
    if (tree.families.some(candidate => candidate.childIds.includes(person!.id))) fail('parentConflict');
    family.childIds.push(person.id);
  } else fail('invalidTarget');
  assertRelationships(tree);
  if (isNew) assertUnique(tree, person.id);
  return tree;
};

export interface FamilyTreePersonDetails {
  name?: string; // Backwards-compatible full-name updates.
  firstName?: string;
  lastName?: string;
  maidenName?: string;
  descriptionName?: string;
  locations?: string[];
  location?: string; // Backwards-compatible single-location updates.
  birthDate?: string;
  deathDate?: string;
  living?: boolean; // Ignored when there is a date of death.
  relationshipGender?: 'male' | 'female';
}

export const updateFamilyMember = (current: FamilyTreeData, personId: string, details: FamilyTreePersonDetails): FamilyTreeData => {
  const tree = validateFamilyTree(current);
  const person = tree.people.find(item => item.id === personId);
  if (!person) fail('invalidTarget');
  const identity = personIdentity(tree, personId);
  let parts = getPersonNameParts(person);
  if (details.firstName !== undefined || details.lastName !== undefined) {
    if (typeof details.firstName !== 'string' || typeof details.lastName !== 'string') fail('invalidName');
    parts = { firstName: normalizePersonName(details.firstName), lastName: normalizePersonName(details.lastName) };
  } else if (details.name !== undefined) {
    if (typeof details.name !== 'string') fail('invalidName');
    const fullName = normalizePersonName(details.name);
    if (fullName !== person.name) parts = getPersonNameParts({ name: fullName });
  }
  if (!parts.firstName) fail('invalidName');
  const name = composePersonName(parts.firstName, parts.lastName);
  if (details.maidenName !== undefined && typeof details.maidenName !== 'string') fail('invalidName');
  if (details.descriptionName !== undefined && typeof details.descriptionName !== 'string') fail('invalidName');
  if (details.location !== undefined && typeof details.location !== 'string') fail('invalidTree');
  if (details.locations !== undefined && (!Array.isArray(details.locations) || details.locations.some(location => typeof location !== 'string'))) fail('invalidTree');
  for (const date of [details.birthDate, details.deathDate]) if (date && !isPartialDate(date)) fail('invalidDate');
  if (!datesInOrder(details.birthDate, details.deathDate)) fail('dateOrder');
  if (details.relationshipGender !== undefined && details.relationshipGender !== 'male' && details.relationshipGender !== 'female') fail('invalidTree');
  person.name = name;
  person.firstName = parts.firstName; person.lastName = parts.lastName;
  if ('maidenName' in details) {
    delete person.maidenName;
    if (details.maidenName !== undefined) person.maidenName = normalizePersonName(details.maidenName);
  }
  if ('descriptionName' in details) {
    delete person.descriptionName;
    if (details.descriptionName && normalizePersonName(details.descriptionName)) person.descriptionName = normalizePersonName(details.descriptionName);
  }
  if ('locations' in details || 'location' in details) {
    delete person.location;
    delete person.locations;
    const locations = getPersonLocations(details);
    if (locations.length) person.locations = locations;
  }
  delete person.birthDate; delete person.deathDate; delete person.living; delete person.relationshipGender;
  if (details.birthDate) person.birthDate = details.birthDate;
  if (details.deathDate) person.deathDate = details.deathDate;
  else if (details.living) person.living = true;
  if (details.relationshipGender) person.relationshipGender = details.relationshipGender;
  if (personIdentity(tree, personId) !== identity) assertUnique(tree, personId);
  return tree;
};

/** Takes someone out of a family, as one of its children or parents. Everyone stays in the tree. */
export const detachFamilyMember = (current: FamilyTreeData, familyId: string, personId: string): FamilyTreeData => {
  const tree = validateFamilyTree(current);
  const family = tree.families.find(item => item.id === familyId);
  if (!family || ![...family.parentIds, ...family.childIds].includes(personId)) fail('invalidTarget');
  family.parentIds = family.parentIds.filter(id => id !== personId);
  family.childIds = family.childIds.filter(id => id !== personId);
  // A parent alone, or children without parents, are no family.
  if (!family.parentIds.length || (family.parentIds.length === 1 && !family.childIds.length)) tree.families = tree.families.filter(item => item !== family);
  return validateFamilyTree(tree);
};

export const canDeleteFamilyMember = (tree: FamilyTreeData, personId: string): boolean =>
  tree.people.some(person => person.id === personId) && !tree.families.some(family => family.parentIds.includes(personId) && family.childIds.length > 0);

export const removeFamilyMember = (current: FamilyTreeData, personId: string): FamilyTreeData => {
  const tree = validateFamilyTree(current);
  if (!tree.people.some(person => person.id === personId)) fail('invalidTarget');
  if (!canDeleteFamilyMember(tree, personId)) fail('hasChildren');
  tree.people = tree.people.filter(person => person.id !== personId);
  tree.families = tree.families.map(family => ({ ...family, parentIds: family.parentIds.filter(id => id !== personId), childIds: family.childIds.filter(id => id !== personId) }))
    .filter(family => family.parentIds.length > 0 && (family.parentIds.length === 2 || family.childIds.length > 0));
  if (tree.rootId === personId) tree.rootId = null;
  return validateFamilyTree(tree);
};
