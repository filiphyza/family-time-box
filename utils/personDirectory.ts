import type { ArchiveDocument, Correspondent, FaceTag, FamilyTreeData, FamilyTreePerson, Language, Photo, PhotoDescriptionPerson } from '../types';
import { getFamilyMaidenNames, getPhotoDescriptionPeople, hasKnownYear, isUnconfirmedPerson, normalizePersonName, personLabel, personNameKey } from './people';
export { isUnconfirmedPerson } from './people';
import { sameValue } from './photoChanges';
import { getFamilyRelationshipLabels } from './familyRelationships';

/**
 * Who is on a photo. Photos store names; several people in the family tree may share one name, so a
 * photo also keeps the tree ids of the people chosen for it (`personIds`, and `personId` on face
 * tags). Those only decide anything when a name belongs to more than one person in the tree.
 * Everything that lists, counts or filters people works with person keys: `id:<tree id>` for
 * someone in the tree, `name:<name>` for a name that is only used on photos.
 */
export type TaggedPhoto = Pick<Photo, 'people' | 'faceTags' | 'personIds' | 'taggedAt' | 'unconfirmed'>;
export interface PeopleIndex { byId: Map<string, FamilyTreePerson>; byName: Map<string, FamilyTreePerson[]> }
export interface PhotoPerson { key: string; name: string; personId?: string }
export interface PersonChoice { name: string; personId?: string }

export const idKey = (personId: string) => `id:${personId}`;
export const nameKey = (name: string) => `name:${personNameKey(name)}`;
export const choiceKey = (choice: PersonChoice) => choice.personId ? idKey(choice.personId) : nameKey(choice.name);

export const indexPeople = (people: FamilyTreePerson[]): PeopleIndex => {
  const byName = new Map<string, FamilyTreePerson[]>();
  for (const person of people) {
    const key = personNameKey(person.name);
    byName.set(key, [...(byName.get(key) || []), person]);
  }
  return { byId: new Map(people.map(person => [person.id, person])), byName };
};

/** Whose face a tag marks. A name shared by several people stays a bare name until one is chosen. */
export const resolveFaceTag = (tag: FaceTag, photo: Pick<Photo, 'personIds'>, index: PeopleIndex): PhotoPerson => {
  const name = normalizePersonName(tag.name);
  const candidates = index.byName.get(personNameKey(name)) || [];
  const chosen = candidates.filter(person => photo.personIds?.includes(person.id));
  const person = candidates.length === 1 ? candidates[0]
    : candidates.find(candidate => candidate.id === tag.personId) || (chosen.length === 1 ? chosen[0] : undefined);
  return person ? { key: idKey(person.id), name: person.name, personId: person.id } : { key: nameKey(name), name };
};

// Photos and indexes are replaced, never changed, so the answer for a photo holds as long as both are the same.
const resolved = new WeakMap<PeopleIndex, WeakMap<TaggedPhoto, PhotoPerson[]>>();
/** Everyone on a photo, each person once, in the order they were added. */
export const resolvePhotoPeople = (photo: TaggedPhoto, index: PeopleIndex): PhotoPerson[] => {
  let known = resolved.get(index);
  if (!known) { known = new WeakMap(); resolved.set(index, known); }
  let people = known.get(photo);
  if (!people) { people = findPhotoPeople(photo, index); known.set(photo, people); }
  return people;
};
const findPhotoPeople = (photo: TaggedPhoto, index: PeopleIndex): PhotoPerson[] => {
  const result = new Map<string, PhotoPerson>();
  const tags = photo.faceTags || [];
  const seen = new Set<string>();
  for (const value of [...(photo.people || []), ...tags.map(tag => tag.name)]) {
    if (typeof value !== 'string') continue;
    const name = normalizePersonName(value), key = personNameKey(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const candidates = index.byName.get(key) || [];
    const matches = candidates.length < 2 ? candidates : candidates.filter(person => photo.personIds?.includes(person.id)
      || tags.some(tag => tag.personId === person.id && personNameKey(tag.name) === key));
    if (matches.length) for (const person of matches) result.set(idKey(person.id), { key: idKey(person.id), name: person.name, personId: person.id });
    else result.set(nameKey(name), { key: nameKey(name), name });
  }
  return [...result.values()];
};

export const setUnconfirmedPerson = <T extends Pick<Photo, 'unconfirmed'>>(photo: T, person: PersonChoice, unconfirmed: boolean): T => {
  if (isUnconfirmedPerson(photo, person) === unconfirmed) return photo;
  const others = (photo.unconfirmed?.people || []).filter(entry => !isUnconfirmedPerson({ unconfirmed: { people: [entry] } }, person));
  return { ...photo, unconfirmed: { ...photo.unconfirmed, people: unconfirmed ? [...others, { name: person.name, ...(person.personId ? { personId: person.personId } : {}) }] : others } };
};

/** Puts someone on the photo and notes when, for "recently used". */
export const addPhotoPerson = <T extends TaggedPhoto>(photo: T, choice: PersonChoice, now = Date.now()): T => {
  const people = photo.people || [];
  const listed = people.some(name => personNameKey(name) === personNameKey(choice.name));
  const linked = !choice.personId || photo.personIds?.includes(choice.personId);
  return { ...photo, people: listed ? people : [...people, choice.name],
    ...(linked ? {} : { personIds: [...(photo.personIds || []), choice.personId!] }),
    taggedAt: { ...photo.taggedAt, [choiceKey(choice)]: now } };
};

/** Takes one person off the photo with their face tags; someone else with the same name stays. */
export const removePhotoPerson = <T extends TaggedPhoto>(photo: T, key: string, index: PeopleIndex): T => {
  const everyone = resolvePhotoPeople(photo, index);
  const person = everyone.find(item => item.key === key);
  if (!person) return photo;
  const sameName = personNameKey(person.name);
  const namesakes = everyone.some(item => item.key !== key && personNameKey(item.name) === sameName);
  const next = { ...photo,
    people: namesakes ? photo.people : (photo.people || []).filter(name => personNameKey(name) !== sameName),
    faceTags: (photo.faceTags || []).filter(tag => resolveFaceTag(tag, photo, index).key !== key && (namesakes || personNameKey(tag.name) !== sameName)) };
  if (photo.personIds && person.personId) next.personIds = photo.personIds.filter(id => id !== person.personId);
  if (photo.taggedAt) { next.taggedAt = { ...photo.taggedAt }; delete next.taggedAt[key]; if (!namesakes) delete next.taggedAt[nameKey(person.name)]; } // the name's own entry is from before they joined the tree
  return setUnconfirmedPerson(next, person, false);
};

/**
 * Removes one face tag, and the person with it: a tag that was wrong must not leave its name on the photo.
 * The person stays when another tag still marks them, and when only a suggestion of their face is
 * turned down although the family had named them on the photo before. When the suggestion had brought the
 * name, another one for the same name takes that over: otherwise the name would look entered by hand.
 */
export const removePhotoFaceTag = <T extends TaggedPhoto>(photo: T, tagId: string, index: PeopleIndex): T => {
  const removed = (photo.faceTags || []).find(tag => tag.id === tagId);
  if (!removed) return photo;
  const rest = photo.faceTags.filter(tag => tag !== removed), { key } = resolveFaceTag(removed, photo, index);
  const sameName = rest.filter(tag => personNameKey(tag.name) === personNameKey(removed.name));
  const byHand = [key, nameKey(removed.name), ...sameName.map(tag => resolveFaceTag(tag, photo, index).key)].some(other => photo.taggedAt?.[other] !== undefined);
  const heir = removed.aiSuggested && removed.aiAddedPerson && !byHand && sameName.every(tag => tag.aiSuggested) ? sameName[0] : undefined;
  const faceTags = heir ? rest.map(tag => tag === heir ? { ...tag, aiAddedPerson: true } : tag) : rest;
  // A tag with a shared name that nobody chose a person for may mean this one too.
  const marked = faceTags.some(tag => [key, nameKey(removed.name)].includes(resolveFaceTag(tag, photo, index).key));
  const named = removed.aiSuggested && !removed.aiAddedPerson;
  const next = { ...(marked || named ? photo : removePhotoPerson(photo, key, index)), faceTags };
  // A namesake of somebody on the photo may have been there only through this tag.
  return resolvePhotoPeople(next, index).some(person => person.key === key) ? next : setUnconfirmedPerson(next, removed, false);
};

/**
 * After the family tree changed, keeps photos pointing at the same people: a renamed person's new
 * name is written, and a name that now belongs to several people gets the id of the one it meant.
 * The returned function gives back the same photo object when nothing changes for it; `needed`
 * tells whether this change can affect any photo at all.
 */
export const relinker = (previous: FamilyTreePerson[], next: FamilyTreePerson[]) => {
  const before = indexPeople(previous), after = indexPeople(next);
  const renamed = new Map<string, string>(); // tree id to the name photos should use from now on
  const shared = new Set<string>(); // tree ids whose name belongs to several people from now on
  for (const person of previous) {
    const current = after.byId.get(person.id);
    if (current) {
      if (current.name !== person.name) renamed.set(person.id, current.name);
      if (after.byName.get(personNameKey(current.name))!.length > 1) shared.add(person.id);
    } else if (after.byName.has(personNameKey(person.name))) {
      // Someone else keeps this name: without a mark the removed person's photos would become theirs.
      const taken = (name: string) => after.byName.has(personNameKey(name)) || [...renamed.values()].some(value => personNameKey(value) === personNameKey(name));
      let name = hasKnownYear(person) ? personLabel(person) : `${person.name} (2)`;
      for (let number = 2; taken(name); number++) name = `${person.name} (${number})`;
      renamed.set(person.id, name);
    }
  }
  const newlyShared = [...shared].some(id => before.byName.get(personNameKey(before.byId.get(id)!.name))!.length < 2);

  const relink = <T extends TaggedPhoto>(photo: T): T => {
    const everyone = resolvePhotoPeople(photo, before);
    const affected = everyone.filter(person => person.personId && (renamed.has(person.personId) || shared.has(person.personId)));
    if (!affected.length) return photo;
    const newNames = new Map<string, string[]>(); // old name key to the names that replace it
    for (const person of affected) if (renamed.has(person.personId!)) {
      const key = personNameKey(person.name);
      newNames.set(key, everyone.filter(item => personNameKey(item.name) === key).map(item => item.personId && renamed.get(item.personId) || item.name));
    }
    const seen = new Set<string>();
    const people = !newNames.size ? photo.people : (photo.people || []).flatMap(name => newNames.get(personNameKey(name)) || [name])
      .filter(name => { const key = personNameKey(name); if (seen.has(key)) return false; seen.add(key); return true; });
    const faceTags = (photo.faceTags || []).map(tag => {
      const { personId } = resolveFaceTag(tag, photo, before);
      if (!personId) return tag;
      const name = renamed.get(personId) || tag.name;
      const link = shared.has(personId) && tag.personId !== personId;
      return name === tag.name && !link ? tag : { ...tag, name, ...(link ? { personId } : {}) };
    });
    const missing = affected.map(person => person.personId!).filter(id => shared.has(id) && !photo.personIds?.includes(id));
    // The marks follow the person, also when they are renamed later.
    let unconfirmed = photo.unconfirmed;
    for (const person of affected) if (isUnconfirmedPerson({ unconfirmed }, person)) {
      unconfirmed = setUnconfirmedPerson(setUnconfirmedPerson({ unconfirmed }, person, false), { name: renamed.get(person.personId!) || person.name, personId: person.personId }, true).unconfirmed;
    }
    if (!newNames.size && !missing.length && faceTags.every((tag, position) => tag === photo.faceTags[position])) return photo;
    return { ...photo, people, faceTags, ...(unconfirmed ? { unconfirmed } : {}), ...(missing.length ? { personIds: [...(photo.personIds || []), ...missing] } : {}) };
  };
  return Object.assign(relink, { needed: renamed.size > 0 || newlyShared });
};

/** A person key after the tree changed: a name that joined the tree becomes that person, and back. */
export const relinkPersonKey = (key: string, previous: FamilyTreePerson[], next: FamilyTreePerson[]): string => {
  if (key.startsWith('id:')) {
    const id = key.slice(3);
    if (next.some(person => person.id === id)) return key;
    const removed = previous.find(person => person.id === id);
    return removed ? nameKey(removed.name) : key;
  }
  const matches = next.filter(person => nameKey(person.name) === key);
  return matches.length === 1 ? idKey(matches[0].id) : key;
};

export interface PersonRef extends PhotoPerson {
  label: string; // The name with the years of birth and death, plus more where that is not enough to tell people apart.
  search: string; // Everything a search box should find this person by.
  photoCount: number;
}

/** How many of the most recently tagged people come before the most frequent ones. */
export const RECENT_PEOPLE = 5;

export interface PeopleDirectory {
  index: PeopleIndex;
  /** Everyone in the tree or on photos: recently tagged first, then by number of photos, then by name. */
  people: PersonRef[];
  photosByPerson: Map<string, Photo[]>;
  onPhoto: (photo: TaggedPhoto) => PhotoPerson[];
  label: (person: PhotoPerson) => string;
  tagLabel: (tag: FaceTag, photo: Pick<Photo, 'personIds'>) => string;
}

const treeIndexes = new WeakMap<FamilyTreePerson[], PeopleIndex>();
/** The same index as long as the people in the tree are the same. */
const treeIndex = (people: FamilyTreePerson[]): PeopleIndex => {
  let index = treeIndexes.get(people);
  if (!index) { index = indexPeople(people); treeIndexes.set(people, index); }
  return index;
};

export const createPeopleDirectory = (tree: FamilyTreeData | null, photos: Photo[], language: Language, others: PhotoPerson[] = []): PeopleDirectory => {
  const index = treeIndex(tree?.people || []);
  const onPhoto = (photo: TaggedPhoto) => resolvePhotoPeople(photo, index);
  const everyone = new Map<string, PhotoPerson>();
  for (const person of index.byId.values()) everyone.set(idKey(person.id), { key: idKey(person.id), name: person.name, personId: person.id });
  // People known only from documents can be chosen everywhere too.
  for (const person of others) if (!everyone.has(person.key)) everyone.set(person.key, person);
  const photosByPerson = new Map<string, Photo[]>();
  const usedAt = new Map<string, number>();
  for (const photo of photos) for (const person of onPhoto(photo)) {
    if (!everyone.has(person.key)) everyone.set(person.key, person);
    if (!photosByPerson.has(person.key)) photosByPerson.set(person.key, []);
    photosByPerson.get(person.key)!.push(photo);
    // The name's own entry counts for someone who was tagged before they joined the tree.
    const at = photo.taggedAt?.[person.key] ?? photo.taggedAt?.[nameKey(person.name)];
    if (at && at > (usedAt.get(person.key) || 0)) usedAt.set(person.key, at);
  }

  // Where name and years are the same, the maiden name and the relationship tell people apart.
  const labels = new Map<string, string>();
  const sameLabel = new Map<string, string[]>();
  for (const person of everyone.values()) {
    const label = person.personId ? personLabel(index.byId.get(person.personId)!) : person.name;
    labels.set(person.key, label);
    sameLabel.set(personNameKey(label), [...(sameLabel.get(personNameKey(label)) || []), person.key]);
  }
  const maidenNames = tree ? getFamilyMaidenNames(tree) : new Map<string, { display: string }>();
  const ambiguous = [...sameLabel.values()].filter(keys => keys.length > 1);
  if (tree && ambiguous.length) {
    const relationships = getFamilyRelationshipLabels(tree, language);
    for (const key of ambiguous.flat()) {
      const personId = everyone.get(key)!.personId;
      if (!personId) continue;
      const maiden = maidenNames.get(personId)?.display;
      labels.set(key, [labels.get(key), maiden && `${language === 'sk' ? 'rod.' : 'née'} ${maiden}`, relationships.get(personId)].filter(Boolean).join(' · '));
    }
  }

  const recent = new Set([...usedAt].sort((a, b) => b[1] - a[1]).slice(0, RECENT_PEOPLE).map(([key]) => key));
  const people = [...everyone.values()].map((person): PersonRef => ({ ...person, label: labels.get(person.key)!, photoCount: photosByPerson.get(person.key)?.length || 0,
    search: [labels.get(person.key), person.name, person.personId && maidenNames.get(person.personId)?.display].filter(Boolean).join(' ') }))
    .sort((a, b) => Number(recent.has(b.key)) - Number(recent.has(a.key))
      || (recent.has(a.key) ? usedAt.get(b.key)! - usedAt.get(a.key)! : 0)
      || b.photoCount - a.photoCount || a.label.localeCompare(b.label));
  const label = (person: PhotoPerson) => labels.get(person.key) || person.name;
  return { index, people, photosByPerson, onPhoto, label, tagLabel: (tag, photo) => label(resolveFaceTag(tag, photo, index)) };
};

/** The spelling the archive already uses, and the person in the tree when the name means just one. */
export const knownPerson = (directory: PeopleDirectory, choice: PersonChoice): PersonChoice => {
  const known = directory.people.filter(person => choice.personId ? person.personId === choice.personId : personNameKey(person.name) === personNameKey(choice.name));
  return known.length === 1 ? { name: known[0].name, ...(known[0].personId ? { personId: known[0].personId } : {}) } : { ...choice, name: normalizePersonName(choice.name) };
};

/** Who a document's sender or recipient is; the tree id keeps pointing at a renamed person. */
export const resolveCorrespondent = (entry: Correspondent, index: PeopleIndex): PhotoPerson => {
  const named = index.byName.get(personNameKey(entry.name)) || [];
  const person = entry.personId && index.byId.get(entry.personId) || (named.length === 1 ? named[0] : undefined);
  return person ? { key: idKey(person.id), name: person.name, personId: person.id } : { key: nameKey(entry.name), name: entry.name };
};

const correspondentRelinker = (previous: FamilyTreePerson[], next: FamilyTreePerson[]) => {
  const before = indexPeople(previous);
  const relink = relinker(previous, next);
  return (entry: Correspondent): Correspondent => {
    const { name, personId } = resolveCorrespondent(entry, before);
    if (!personId) return entry;
    const [current] = relink({ people: [name], faceTags: [], personIds: [personId] }).people;
    const { personId: _, ...rest } = entry;
    return { ...rest, name: current, ...(next.some(person => person.id === personId) ? { personId } : {}) };
  };
};
/** After the family tree changed, keeps the senders and recipients of a document pointing at the same people. */
export const documentRelinker = (previous: FamilyTreePerson[], next: FamilyTreePerson[]) => {
  const person = correspondentRelinker(previous, next);
  return (document: ArchiveDocument): ArchiveDocument => ({ ...document, senders: (document.senders || []).map(person), recipients: (document.recipients || []).map(person) });
};

export type PhotoPeople = Pick<Photo, 'id' | 'people' | 'faceTags' | 'personIds' | 'unconfirmed'>;
/** A photo with its people changed; the same object when nothing did. */
export const withPeople = (photo: Photo, change: (photo: PhotoPeople) => PhotoPeople): Photo => {
  const { id, people, faceTags, personIds, unconfirmed } = photo;
  const old: PhotoPeople = { id, people, faceTags, ...(personIds ? { personIds } : {}), ...(unconfirmed ? { unconfirmed } : {}) }, next = change(old);
  if (sameValue(old, next)) return photo;
  const { personIds: _, unconfirmed: __, ...rest } = photo;
  return { ...rest, ...next };
};

/** A record before and after names were changed in it. */
export interface Renamed<R> { before: R; after: R }

// `written` is what a rename saved, `target` what should be there instead. What others changed in `stored` since stays.
const takeBackItems = <T>(stored: T[], written: T[], target: T[]): T[] => {
  const has = (list: T[], item: T) => list.some(other => sameValue(other, item));
  const gone = written.filter(item => !has(target, item)), back = target.filter(item => !has(written, item));
  // Someone who was taken off meanwhile stays off.
  if (gone.length === back.length) return unique(stored.map(item => back[gone.findIndex(other => sameValue(other, item))] ?? item));
  // Two people who had got the same name, or an id that was added.
  if (gone.length && !stored.some(item => has(gone, item))) return stored;
  return unique([...stored.filter(item => !has(gone, item)), ...back]);
};
const unique = <T>(items: T[]): T[] => items.filter((item, position) => items.findIndex(other => sameValue(other, item)) === position);
const takeBackNames = <T extends { id?: string; name: string; personId?: string }>(stored: T[], written: T[], target: T[]): T[] => stored.map(item => {
  const { name, personId } = target[written.findIndex(other => other.id === item.id && other.name === item.name && other.personId === item.personId)] ?? item;
  const { personId: _, ...rest } = item;
  return { ...rest, name, ...(personId ? { personId } : {}) } as T;
});

/** Undoes a rename on a photo as it is stored now. */
export const takeBackPhotoNames = (stored: PhotoPeople, written: PhotoPeople, target: PhotoPeople): PhotoPeople => {
  if (sameValue(stored, written)) return target;
  const personIds = takeBackItems(stored.personIds || [], written.personIds || [], target.personIds || []);
  const unsure = takeBackItems(stored.unconfirmed?.people || [], written.unconfirmed?.people || [], target.unconfirmed?.people || []);
  const { personIds: _, ...rest } = stored;
  return { ...rest, people: takeBackItems(stored.people || [], written.people || [], target.people || []),
    faceTags: takeBackNames(stored.faceTags || [], written.faceTags || [], target.faceTags || []),
    ...(personIds.length || target.personIds ? { personIds } : {}), ...(stored.unconfirmed?.people ? { unconfirmed: { ...stored.unconfirmed, people: unsure } } : {}) };
};
/** Undoes a rename in a document as it is stored now. */
export const takeBackDocumentNames = (stored: ArchiveDocument, written: ArchiveDocument, target: ArchiveDocument): ArchiveDocument => ({ ...stored,
  senders: takeBackNames(stored.senders || [], written.senders || [], target.senders || []), recipients: takeBackNames(stored.recipients || [], written.recipients || [], target.recipients || []) });

/**
 * Face tags and wording for an AI caption: each person's own preferred name. Two people with one
 * name on the same photo are sent under their preferred names, so neither gets the other's.
 */
export const captionContext = (photo: TaggedPhoto, index: PeopleIndex): { faceTags: FaceTag[]; people: PhotoDescriptionPerson[]; unconfirmedPeople: string[] } => {
  const everyone = resolvePhotoPeople(photo, index);
  const names = everyone.map(person => personNameKey(person.name));
  const treePerson = (person: PhotoPerson) => person.personId ? index.byId.get(person.personId) : undefined;
  const wording = new Map(everyone.filter((_, position) => names.indexOf(names[position]) !== names.lastIndexOf(names[position]))
    .map(person => [person.key, normalizePersonName(treePerson(person)?.descriptionName || '') || person.name]));
  const faceTags = (photo.faceTags || []).map(tag => {
    const name = wording.get(resolveFaceTag(tag, photo, index).key);
    return name ? { ...tag, name } : tag;
  });
  const described = everyone.filter(person => !wording.has(person.key)).map(treePerson).filter((person): person is FamilyTreePerson => Boolean(person));
  const unconfirmedPeople = everyone.filter(person => isUnconfirmedPerson(photo, person))
    .map(person => wording.get(person.key) || normalizePersonName(treePerson(person)?.descriptionName || '') || person.name);
  return { faceTags, unconfirmedPeople, people: getPhotoDescriptionPeople({ people: everyone.map(person => wording.get(person.key) || person.name), faceTags }, described) };
};
