import type { FamilyTreeData, FamilyTreeFamily, FamilyTreePerson } from '../types';
import { assertUnique, FamilyTreeError, personIdentity, validateFamilyTree, type FamilyTreeErrorCode } from './familyTree';
import { datesInOrder } from './partialDates';
import { composePersonName, getPersonNameParts, personLabel, type PersonNameParts } from './people';
import { sameValue } from './photoChanges';

type Fields = Record<string, unknown>;

interface PersonEdit {
  before: FamilyTreePerson;
  after: FamilyTreePerson;
  /** New first and last name, each on its own: the full name follows from them. */
  name: Partial<PersonNameParts>;
  /** New values; undefined removes the field. */
  fields: Fields;
  places?: { added: string[]; removed: string[] };
}

/** A couple or a parent with their children, as they were after the edit. */
interface FamilyEdit extends FamilyTreeFamily {
  addedParents: string[];
  addedChildren: string[];
  /** Taken out of the family, but not out of the tree. */
  unlinkedParents: string[];
  unlinkedChildren: string[];
}

/**
 * What an edit did to the family tree, instead of what the tree looked like afterwards: applied to the tree as it is
 * stored by then, it leaves alone what another device changed.
 */
export interface TreeEdit {
  added: FamilyTreePerson[];
  changed: PersonEdit[];
  removed: FamilyTreePerson[];
  families: FamilyEdit[];
  /** The starting person. */
  root?: { from: string | null; to: string | null };
  /** Names of everyone the edit is about, to tell the user about it. */
  labels: Record<string, string>;
}

// These describe one thing, so the later edit decides about all of them.
const TOGETHER = [['deathDate', 'living'], ['avatarPhotoId', 'avatarCrop']];
const NAME_FIELDS = ['name', 'firstName', 'lastName'] as const;

const fail = (code: FamilyTreeErrorCode): never => { throw new FamilyTreeError(code); };

/** A family needs a couple, or a parent with a child. */
const keepsFamily = ({ parentIds, childIds }: Pick<FamilyTreeFamily, 'parentIds' | 'childIds'>) => parentIds.length === 2 || parentIds.length === 1 && childIds.length > 0;

const personEdit = (before: FamilyTreePerson, after: FamilyTreePerson): PersonEdit | null => {
  const old = before as unknown as Fields, now = after as unknown as Fields;
  const keys = new Set([...Object.keys(old), ...Object.keys(now)].filter(key => !NAME_FIELDS.includes(key as 'name') && !sameValue(old[key], now[key])));
  for (const group of TOGETHER) if (group.some(key => keys.has(key))) for (const key of group) keys.add(key);
  const edit: PersonEdit = { before, after, name: {}, fields: {} };
  const oldParts = getPersonNameParts(before), parts = getPersonNameParts(after);
  for (const part of ['firstName', 'lastName'] as const) if (parts[part] !== oldParts[part]) edit.name[part] = parts[part];
  if (keys.has('locations')) {
    const added = (after.locations || []).filter(place => !before.locations?.includes(place));
    const removed = (before.locations || []).filter(place => !after.locations?.includes(place));
    if (added.length || removed.length) { edit.places = { added, removed }; keys.delete('locations'); }
  }
  for (const key of keys) edit.fields[key] = now[key];
  return keys.size || edit.places || NAME_FIELDS.some(key => old[key] !== now[key]) ? edit : null;
};

const applyPersonEdit = (stored: FamilyTreePerson, { before, after, name, fields, places }: PersonEdit): FamilyTreePerson => {
  const next = { ...stored } as unknown as Fields & FamilyTreePerson;
  const parts = { ...getPersonNameParts(stored), ...name };
  if (name.firstName !== undefined || name.lastName !== undefined) next.name = composePersonName(parts.firstName, parts.lastName);
  if (stored.firstName !== undefined || after.firstName !== undefined) Object.assign(next, parts);
  for (const [key, value] of Object.entries(fields)) if (value === undefined) delete next[key]; else next[key] = value;
  if (places) {
    const kept = (stored.locations || []).filter(place => !places.removed.includes(place));
    // In the order the user gave them, unless they are others by now.
    next.locations = sameValue(stored.locations || [], before.locations || []) ? after.locations || [] : [...kept, ...places.added.filter(place => !kept.includes(place))];
    if (!next.locations.length) delete next.locations;
  }
  return next;
};

/** What turned `before` into `after`; null when nothing did. */
export const treeEdit = (before: FamilyTreeData, after: FamilyTreeData): TreeEdit | null => {
  const old = new Map(before.people.map(person => [person.id, person])), now = new Map(after.people.map(person => [person.id, person]));
  const removed = before.people.filter(person => !now.has(person.id));
  const oldFamilies = new Map(before.families.map(family => [family.id, family])), families: FamilyEdit[] = [];
  for (const family of after.families) {
    const known = oldFamilies.get(family.id);
    oldFamilies.delete(family.id);
    const edit = { ...family, addedParents: family.parentIds.filter(id => !known?.parentIds.includes(id)), addedChildren: family.childIds.filter(id => !known?.childIds.includes(id)),
      unlinkedParents: (known?.parentIds || []).filter(id => now.has(id) && !family.parentIds.includes(id)), unlinkedChildren: (known?.childIds || []).filter(id => now.has(id) && !family.childIds.includes(id)) };
    if (edit.addedParents.length || edit.addedChildren.length || edit.unlinkedParents.length || edit.unlinkedChildren.length) families.push(edit);
  }
  for (const { id, parentIds, childIds } of oldFamilies.values()) {
    const parents = parentIds.filter(id => now.has(id)), children = childIds.filter(id => now.has(id));
    // One that is gone only because someone was removed says nothing about the others in it. (Nobody with children can be.)
    const unlinkedParents = parents.length === 2 ? parents : [];
    if (parentIds.length && (unlinkedParents.length || children.length)) families.push({ id, parentIds: [], childIds: [], addedParents: [], addedChildren: [], unlinkedParents, unlinkedChildren: children });
  }
  const edit: TreeEdit = {
    added: after.people.filter(person => !old.has(person.id)), removed, families, labels: {},
    changed: after.people.flatMap(person => old.has(person.id) ? personEdit(old.get(person.id)!, person) || [] : []),
    ...(before.rootId !== after.rootId ? { root: { from: before.rootId, to: after.rootId } } : {}),
  };
  if (!edit.added.length && !edit.changed.length && !removed.length && !families.length && !edit.root) return null;
  for (const id of families.flatMap(family => [...family.parentIds, ...family.childIds, ...family.unlinkedParents, ...family.unlinkedChildren])) edit.labels[id] = personLabel(now.get(id)!);
  return edit;
};

/** Links the people of an edited family who are still in the tree, in the family they belong to by now. */
const applyFamilyEdit = (families: FamilyTreeFamily[], edit: FamilyEdit, exists: (id: string) => boolean): void => {
  if (!edit.addedParents.length && !edit.addedChildren.length) return;
  const own = families.find(family => family.id === edit.id);
  // In a family that is not there any more, or that was not there before, the parents have to be linked as well.
  const parents = (own ? edit.addedParents : edit.parentIds).filter(exists), children = edit.addedChildren.filter(exists);
  if (!parents.length && !children.length) fail('goneElsewhere');
  // Someone who got a partner or a parent elsewhere meanwhile already has a family: both belong to that one.
  let target = own ?? families.find(family => family.parentIds.some(id => parents.includes(id)))
    ?? families.find(family => family.childIds.some(id => children.includes(id)));
  if (!target) families.push(target = { id: edit.id, parentIds: [], childIds: [] });
  for (const id of parents) if (!target.parentIds.includes(id)) {
    if (target.parentIds.length >= 2 || families.some(family => family.parentIds.includes(id))) fail('changedElsewhere');
    target.parentIds.push(id);
  }
  for (const id of children) if (!target.childIds.includes(id)) {
    if (families.some(family => family.childIds.includes(id))) fail('changedElsewhere');
    target.childIds.push(id);
  }
  if (!keepsFamily(target)) fail('goneElsewhere');
  // The user saw a new parent with these children, or a new child with these parents: not if they were separated since.
  const seen = [...(edit.addedParents.length ? edit.childIds : []), ...(edit.addedChildren.length ? edit.parentIds : [])].filter(exists);
  if (!seen.every(id => target.parentIds.includes(id) || target.childIds.includes(id))) fail('changedElsewhere');
};

/**
 * The stored tree with the edit made in it. Making it twice changes nothing more. Throws a FamilyTreeError when the edit
 * does not fit what others have done since, exactly as if the user had tried it in the stored tree.
 */
export const applyTreeEdit = (stored: FamilyTreeData, edit: TreeEdit): FamilyTreeData => {
  const people = new Map(stored.people.map(person => [person.id, person]));
  let families = stored.families.map(family => ({ ...family, parentIds: [...family.parentIds], childIds: [...family.childIds] }));
  let { rootId } = stored;

  for (const { id, unlinkedParents, unlinkedChildren } of edit.families) for (const family of families) if (family.id === id) {
    family.parentIds = family.parentIds.filter(id => !unlinkedParents.includes(id));
    family.childIds = family.childIds.filter(id => !unlinkedChildren.includes(id));
  }
  const removed = new Set(edit.removed.map(person => person.id).filter(id => people.has(id)));
  if (removed.size) {
    if (families.some(family => family.parentIds.some(id => removed.has(id)) && family.childIds.some(id => !removed.has(id)))) fail('hasChildren');
    for (const id of removed) people.delete(id);
    for (const family of families) {
      family.parentIds = family.parentIds.filter(id => !removed.has(id));
      family.childIds = family.childIds.filter(id => !removed.has(id));
    }
    if (rootId && removed.has(rootId)) rootId = null;
  }
  if (removed.size || edit.families.some(family => family.unlinkedParents.length || family.unlinkedChildren.length)) families = families.filter(keepsFamily);

  const renamed: string[] = []; // people who may have to be told apart from everyone else again
  for (const change of edit.changed) {
    const { id } = change.after, known = people.get(id);
    if (!known) return fail('goneElsewhere');
    const next = applyPersonEdit(known, change);
    if (!datesInOrder(next.birthDate, next.deathDate)) fail('dateOrder');
    if (next.name !== known.name || next.maidenName !== known.maidenName || next.birthDate !== known.birthDate) renamed.push(id);
    people.set(id, next);
  }
  const added = edit.added.filter(person => !people.has(person.id));
  for (const person of added) people.set(person.id, person);

  for (const family of edit.families) applyFamilyEdit(families, family, id => people.has(id));
  if (edit.root && edit.root.to !== rootId && edit.root.to !== null) {
    // Nobody can choose another starting person later, so one who was chosen elsewhere meanwhile stays.
    if (edit.root.from === null && rootId !== null) fail('startedElsewhere');
    rootId = edit.root.to;
  }

  const tree = { rootId, people: [...people.values()], families };
  // Two people who could not be told apart before are no reason to refuse an edit that leaves that as it was.
  for (const id of renamed) if (personIdentity(tree, id) !== personIdentity(stored, id)) assertUnique(tree, id);
  for (const { id } of added) assertUnique(tree, id);
  try { return validateFamilyTree(tree); }
  catch { return fail('changedElsewhere'); }
};

/**
 * Whether an edit that may have arrived can be made again, now that `stored` does not have it. `seen` is the tree it
 * was made in. Never when it adds someone: they may have been removed since.
 */
export const canRepeatTreeEdit = (edit: TreeEdit, seen: FamilyTreeData, stored: FamilyTreeData): boolean => !edit.added.length && sameValue(seen, stored);

/** What an edit did, for the user: who was added, removed, linked or detached, and the new details. */
export interface TreeEditSummary { added: string[]; removed: string[]; linked: string[]; detached: string[]; changed: { name: string; fields: Fields }[] }
export const treeEditSummary = ({ added, removed, changed, families, labels }: TreeEdit): TreeEditSummary => ({
  added: added.map(personLabel), removed: removed.map(personLabel),
  linked: families.filter(family => family.addedParents.length || family.addedChildren.length).map(({ parentIds, childIds, addedParents, addedChildren }) => {
    // Everyone the edit linked, with those they were linked to.
    const children = addedParents.length ? childIds : addedChildren;
    return [parentIds, children].filter(ids => ids.length).map(ids => ids.map(id => labels[id]).join(' + ')).join(' – ');
  }).filter(Boolean),
  detached: families.map(({ parentIds, childIds, unlinkedParents, unlinkedChildren }) =>
    // Children who only moved to the couple their parent joined were linked, not detached.
    unlinkedChildren.length && unlinkedChildren.every(id => families.some(family => family.addedChildren.includes(id))) ? '' :
    // Those who left, with those they left.
    [unlinkedChildren.length ? unlinkedChildren : unlinkedParents, unlinkedChildren.length ? parentIds : childIds].filter(ids => ids.length).map(ids => ids.map(id => labels[id]).join(' + ')).join(' – ')
  ).filter((text, index) => text && (families[index].unlinkedParents.length || families[index].unlinkedChildren.length)),
  changed: changed.map(({ before, name, fields, places, after }) => ({ name: personLabel(before), fields: { ...name, ...fields, ...(places ? { locations: after.locations || [] } : {}) } })),
});
