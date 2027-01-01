import type { Photo, FamilyTreeData, FamilyTreePerson, PhotoDescriptionPerson } from '../types';

export const normalizePersonName = (name: string): string => name.normalize('NFC').trim().replace(/\s+/g, ' ');
const nameKeys = new Map<string, string>(); // the few names of the archive are asked for over and over
export const personNameKey = (name: string): string => {
  let key = nameKeys.get(name);
  if (key === undefined) { key = normalizePersonName(name).toLowerCase(); nameKeys.set(name, key); }
  return key;
};

export const collectArchivePeople = (photos: Pick<Photo, 'people' | 'faceTags'>[]): string[] => {
  const names = new Map<string, string>();
  for (const photo of photos) {
    for (const value of [...(photo.people || []), ...(photo.faceTags || []).map(tag => tag.name)]) {
      if (typeof value !== 'string') continue;
      const name = normalizePersonName(value);
      if (name && !names.has(personNameKey(name))) names.set(personNameKey(name), name);
    }
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
};

/** By tree id when both have one, otherwise by name. */
export const isSamePerson = (entry: { name: string; personId?: string }, person: { name: string; personId?: string }) => entry.personId && person.personId ? entry.personId === person.personId
  : personNameKey(entry.name) === personNameKey(person.name);
/** Whether the family marked this person on the photo as a guess. */
export const isUnconfirmedPerson = (photo: Pick<Photo, 'unconfirmed'>, person: { name: string; personId?: string }): boolean =>
  (photo.unconfirmed?.people || []).some(entry => isSamePerson(entry, person));

const yearOf = (value?: string) => /^\d{4}/.exec(value || '')?.[0] || '';

interface NamedLife { name: string; birthDate?: string; deathDate?: string; living?: boolean }

export const hasKnownYear = (person: Omit<NamedLife, 'name'>): boolean => Boolean(yearOf(person.birthDate) || yearOf(person.deathDate));

/** Years as shown after every name: "(1890 - 1962)", "(1890 - ?)", "(? - ?)", and "(1989)" for someone confirmed to be living. */
export const lifeYears = (person: Omit<NamedLife, 'name'>): string => {
  const birth = yearOf(person.birthDate) || '?';
  return person.living && !person.deathDate ? `(${birth})` : `(${birth} - ${yearOf(person.deathDate) || '?'})`;
};

/** A name without years typed into it, e.g. "Ján Hyža (1843)", when they repeat the known ones. */
export const nameWithoutYears = (person: NamedLife): string => {
  const known = [yearOf(person.birthDate), yearOf(person.deathDate)].filter(Boolean);
  if (!known.length) return person.name;
  return normalizePersonName(person.name.replace(/\([\s\d*†?–-]+\)/g, part => {
    const years = part.match(/\d{4}/g) || [];
    return years.length && years.every(year => known.includes(year)) ? ' ' : part;
  })) || person.name;
};

/** How the app writes a person's name wherever it is shown. */
export const personLabel = (person: NamedLife): string => `${nameWithoutYears(person)} ${lifeYears(person)}`;

export interface PersonNameParts { firstName: string; lastName: string }
export const composePersonName = (firstName: string, lastName: string): string => normalizePersonName(`${firstName} ${lastName}`);
export const getPersonNameParts = (person: Pick<FamilyTreePerson, 'name' | 'firstName' | 'lastName'>): PersonNameParts => {
  if (person.firstName !== undefined && person.lastName !== undefined) return { firstName: normalizePersonName(person.firstName), lastName: normalizePersonName(person.lastName) };
  // Existing archives have a single name. Keep their display names unchanged and let the user correct the split.
  // Years typed after the name ("Ján Hyža (1843)") stay with the last name.
  const [, name, years = ''] = /^(.*?)( \([\s\d*†?–-]+\))?$/.exec(normalizePersonName(person.name))!;
  const parts = name.split(' ');
  return parts.length > 1 ? { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] + years } : { firstName: parts[0] + years, lastName: '' };
};

export interface MaidenNameInfo { value: string; inheritedValue: string; inherited: boolean; display: string; fatherName?: string }
/** A last name without years typed after it: those belong to one person, not to the family. */
export const familyName = (person: FamilyTreePerson) => getPersonNameParts(person).lastName.replace(/ ?\([\s\d*†?–-]+\)$/, '');
export const getFamilyMaidenNames = (tree: FamilyTreeData): Map<string, MaidenNameInfo> => {
  const people = new Map(tree.people.map(person => [person.id, person]));
  const parentFamilies = new Map(tree.families.flatMap(family => family.childIds.map(id => [id, family] as const)));
  return new Map(tree.people.map(person => {
    const fathers = (parentFamilies.get(person.id)?.parentIds || []).map(id => people.get(id)).filter(parent => parent?.relationshipGender === 'male');
    // Parent roles are currently expressed by relationship titles. Do not guess from names or parent order.
    const father = fathers.length === 1 ? fathers[0] : undefined;
    const inheritedValue = father ? familyName(father) : '';
    const inherited = person.maidenName === undefined;
    const value = inherited ? inheritedValue : normalizePersonName(person.maidenName);
    const display = value && personNameKey(value) !== personNameKey(familyName(person)) ? value : '';
    return [person.id, { value, inheritedValue, inherited, display, ...(father ? { fatherName: personLabel(father) } : {}) }];
  }));
};


// Include only identities tagged on this photo, never the rest of the family library.
export const getPhotoDescriptionPeople = (photo: Pick<Photo, 'people' | 'faceTags'>, familyPeople: Pick<FamilyTreePerson, 'name' | 'descriptionName'>[] = []): PhotoDescriptionPerson[] => {
  const people = new Map(familyPeople.map(person => [personNameKey(person.name), person]));
  return collectArchivePeople([photo]).map(tagName => {
    const person = people.get(personNameKey(tagName));
    const name = person?.name || tagName;
    return { name, descriptionName: normalizePersonName(person?.descriptionName || '') || name };
  });
};

// Enforce saved wording if the model repeats an archive identity. Match whole
// names in one pass, protecting labels already used and longer overlapping names.
export const applyPhotoDescriptionNames = (description: string, people: PhotoDescriptionPerson[]): string => {
  const references = new Map(people.map(({ name, descriptionName }) => {
    const archiveName = normalizePersonName(name);
    return [personNameKey(archiveName), { name: archiveName, descriptionName: normalizePersonName(descriptionName) || archiveName }] as const;
  }).filter(([, person]) => person.name));
  if (![...references.values()].some(person => person.name !== person.descriptionName)) return description;

  const preferredNames = new Set([...references.values()].map(person => personNameKey(person.descriptionName)));
  const labels = [...new Set([...references.values()].flatMap(person => [person.name, person.descriptionName]))];
  const alternatives = labels.sort((a, b) => b.length - a.length).map(label =>
    label.split(' ').map(part => part.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&')).join('\\s+'),
  ).join('|');
  const boundary = '[\\p{L}\\p{M}\\p{N}_]';
  const pattern = new RegExp('(?<!' + boundary + ')(?:' + alternatives + ')(?!' + boundary + ')', 'giu');
  return description.normalize('NFC').replace(pattern, match => {
    const key = personNameKey(match);
    return preferredNames.has(key) ? match : references.get(key)?.descriptionName || match;
  });
};
