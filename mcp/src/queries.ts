import type { FaceTag, FamilyTreeData, FamilyTreePerson, Photo, SeriesRef } from '../../types';
import { getFamilyRelationshipLabels } from '../../utils/familyRelationships';
import { getFamilyMaidenNames, isSamePerson, isUnconfirmedPerson, personLabel, personNameKey } from '../../utils/people';
import { indexPeople, nameKey, idKey, resolveFaceTag, resolvePhotoPeople, type PhotoPerson } from '../../utils/personDirectory';
import { getPersonLocations } from '../../utils/familyTree';
import { isPartialDate } from '../../utils/partialDates';
import { comparePhotoDates } from '../../utils/photoDates';
import { waitingPairs } from '../../utils/duplicatePairs';
import { collectSeries, type PhotoSeries } from '../../utils/photoSeries';
import { fileTexts, shownScanId } from '../../utils/fileSource';
import type { ArchivePhoto } from './archive';

/**
 * Pure read-only views over the archive. Everything the tools return is built here so it can be
 * tested without a data source. Conventions carried over from the app:
 * - Values the AI suggested (violet in the app) are reported separately and never mixed with
 *   confirmed data, because the family has not checked them.
 * - Dates are partial: YYYY, YYYY-MM or YYYY-MM-DD; '' means unknown.
 * - Relationship titles are seen from the tree's starting person: whoever is signed in, or the stored one for a folder.
 */

// ---------- small helpers ----------

export const fold = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

const dateRange = (value: string | undefined): [number, number] | null => {
  if (!value || value.startsWith('--') || !isPartialDate(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month || 12, 0)).getUTCDate();
  return [year * 10000 + (month || 1) * 100 + (day || 1), year * 10000 + (month || 12) * 100 + (day || (month ? lastDay : 31))];
};

export const parseDateFilter = (value: string | undefined, label: string): [number, number] | null => {
  if (!value) return null;
  const range = dateRange(value);
  if (!range) throw new Error(`${label} must be YYYY, YYYY-MM or YYYY-MM-DD (got "${value}").`);
  return range;
};

const suggestedFaceTag = (tag: FaceTag) => tag.aiSuggested === true;

export type SuggestableField = 'dateOfPhoto' | 'location' | 'description';

/** Same rule as the app: a field holds an unconfirmed AI value while it equals aiMetadata[field].value. */
export const isSuggestedValue = (photo: ArchivePhoto, field: SuggestableField): boolean =>
  Boolean(photo.aiMetadata?.[field]?.value && photo.aiMetadata[field]!.value === photo[field]);

/** The family's own value of a field ('' while the field only holds a suggestion). */
export const confirmedValue = (photo: ArchivePhoto, field: SuggestableField): string =>
  isSuggestedValue(photo, field) ? '' : (photo[field] || '');

/** Names on the photo that a person confirmed (an AI tag that introduced a name does not count). */
export const confirmedPeople = (photo: ArchivePhoto): string[] => {
  const tentative = new Set(photo.faceTags.filter(tag => suggestedFaceTag(tag) && tag.aiAddedPerson).map(tag => personNameKey(tag.name)));
  const confirmedTagged = new Set(photo.faceTags.filter(tag => !suggestedFaceTag(tag)).map(tag => personNameKey(tag.name)));
  return photo.people.filter(name => !tentative.has(personNameKey(name)) || confirmedTagged.has(personNameKey(name)));
};

export const suggestedPeople = (photo: ArchivePhoto): string[] => {
  const confirmed = new Set(confirmedPeople(photo).map(personNameKey));
  const names = photo.faceTags.filter(suggestedFaceTag).map(tag => tag.name).filter(name => !confirmed.has(personNameKey(name)));
  return [...new Map(names.map(name => [personNameKey(name), name])).values()];
};

const unnamedFaceCount = (photo: ArchivePhoto) =>
  Math.max(0, (photo.detectedFaceCount ?? 0) - photo.faceTags.filter(tag => !suggestedFaceTag(tag)).length);

export const hasPendingSuggestions = (photo: ArchivePhoto) =>
  photo.faceTags.some(suggestedFaceTag) || (['dateOfPhoto', 'location', 'description'] as const).some(field => isSuggestedValue(photo, field));

const truncate = (value: string, length: number) => value.length > length ? `${value.slice(0, length - 1).trimEnd()}…` : value;

export interface PersonResolver {
  tree: FamilyTreeData;
  byId: Map<string, FamilyTreePerson>;
  find(reference: string): FamilyTreePerson | undefined;
  photoIsOf(photo: ArchivePhoto, person: { id?: string; name: string }, includeSuggested?: boolean): boolean;
  /** Everyone on the photo with their tree ids; people who share a name stay apart. */
  peopleOn(photo: ArchivePhoto, includeSuggested?: boolean): PhotoPerson[];
  faceOf(tag: FaceTag, photo: ArchivePhoto): PhotoPerson;
  /** The name as the app writes it, with the years of birth and death: "Ján Hyža (1930 - 1999)". */
  label(person: PhotoPerson): string;
}

export const personResolver = (tree: FamilyTreeData): PersonResolver => {
  const index = indexPeople(tree.people);
  const { byId } = index;
  const only = (matches: FamilyTreePerson[], reference: string) => {
    if (matches.length > 1) throw new Error(`Several people match "${reference}": ${matches.map(person => `${personLabel(person)} [id ${person.id}]`).join('; ')}. Use the id of the one you mean.`);
    return matches[0];
  };
  const confirmed = new WeakMap<ArchivePhoto, PhotoPerson[]>(), all = new WeakMap<ArchivePhoto, PhotoPerson[]>();
  const peopleOn = (photo: ArchivePhoto, includeSuggested = false) => {
    const cache = includeSuggested ? all : confirmed;
    let people = cache.get(photo);
    if (!people) {
      people = resolvePhotoPeople(includeSuggested ? photo
        : { people: confirmedPeople(photo), personIds: photo.personIds, faceTags: photo.faceTags.filter(tag => !suggestedFaceTag(tag)) }, index);
      cache.set(photo, people);
    }
    return people;
  };
  return {
    tree, byId, peopleOn,
    faceOf: (tag, photo) => resolveFaceTag(tag, photo, index),
    label: ({ name, personId }) => personId ? personLabel(byId.get(personId)!) : name,
    find(reference) {
      const value = reference.trim();
      return byId.get(value) || only(index.byName.get(personNameKey(value)) || [], value)
        || only(tree.people.filter(person => fold(person.name) === fold(value) || fold(personLabel(person)) === fold(value)), value);
    },
    photoIsOf(photo, person, includeSuggested = false) {
      const key = person.id ? idKey(person.id) : nameKey(person.name);
      return peopleOn(photo, includeSuggested).some(item => item.key === key);
    },
  };
};

// ---------- photos ----------

const seriesOf = ({ id, name, cover }: SeriesRef) => ({ id, name, cover: Boolean(cover) });

/** The series called so. After an interrupted rename some photos still have the old name; the series is found by both. */
export const seriesCalled = (all: PhotoSeries[], name: string) => all.filter(({ photos }) => photos.some(photo => fold(photo.series!.name) === fold(name)));

/** The series with this id or name. Of two with the same name none is guessed. */
export const findSeries = (photos: ArchivePhoto[], reference: string): PhotoSeries => {
  const all = collectSeries(photos as Photo[]), value = reference.trim();
  const named = seriesCalled(all, value), found = all.find(({ id }) => id === value) ?? named[0];
  if (found?.id !== value && named.length > 1) throw new Error(`Several series are called "${reference}": ${named.map(({ id, photos: { length } }) => `${length} ${length === 1 ? 'photo' : 'photos'} [id ${id}]`).join('; ')}. Use the id of the one you mean.`);
  if (!found) throw new Error(`There is no series "${reference}". list_series shows all of them.`);
  return found;
};

export interface PhotoSummary {
  id: string;
  date: string;
  hasPendingSuggestions?: boolean;
  location?: string;
  description?: string;
  notes?: string;
  familyUnsureAbout?: string[];
  people: string[];
  suggestedPeople?: string[];
  tags?: string[];
  series?: Required<SeriesRef>;
  needsRescan?: boolean;
  fileName: string;
  hasRestoredVersion: boolean;
}

/** What the family marked as a guess: "date", "location" and people's names. What is only suggested is not the family's. */
const familyUnsureAbout = (photo: ArchivePhoto, resolver: PersonResolver): string[] => [
  ...(photo.unconfirmed?.date && confirmedValue(photo, 'dateOfPhoto') ? ['date'] : []),
  ...(photo.unconfirmed?.location && confirmedValue(photo, 'location') ? ['location'] : []),
  ...(photo.unconfirmed?.people || []).filter(entry => resolver.peopleOn(photo).some(person => isSamePerson(entry, person))).map(({ name }) => `person: ${name}`),
];

export const summarizePhoto = (photo: ArchivePhoto, resolver: PersonResolver): PhotoSummary => {
  const people = resolver.peopleOn(photo);
  const suggested = resolver.peopleOn(photo, true).filter(person => !people.some(other => other.key === person.key));
  const location = confirmedValue(photo, 'location');
  const description = confirmedValue(photo, 'description');
  const unsure = familyUnsureAbout(photo, resolver);
  return {
    id: photo.id,
    date: confirmedValue(photo, 'dateOfPhoto') || 'unknown',
    ...(hasPendingSuggestions(photo) ? { hasPendingSuggestions: true } : {}),
    ...(location ? { location } : {}),
    ...(description ? { description: truncate(description, 240) } : {}),
    ...(photo.notes?.trim() ? { notes: truncate(photo.notes.trim(), 240) } : {}),
    ...(unsure.length ? { familyUnsureAbout: unsure } : {}),
    people: people.map(resolver.label),
    ...(suggested.length ? { suggestedPeople: suggested.map(resolver.label) } : {}),
    ...(photo.tags.length ? { tags: photo.tags } : {}),
    ...(photo.series ? { series: seriesOf(photo.series) } : {}),
    ...(photo.needsRescan ? { needsRescan: true } : {}),
    fileName: photo.fileName,
    hasRestoredVersion: !!photo.restoredUrl,
  };
};

export interface PhotoSearch {
  text?: string;
  person?: string;
  tag?: string;
  location?: string;
  dateFrom?: string;
  dateTo?: string;
  undated?: boolean;
  withoutPeople?: boolean;
  withUnnamedFaces?: boolean;
  withPendingSuggestions?: boolean;
  series?: string; // id or name
  needsRescan?: boolean;
  sort?: 'date' | 'date_desc' | 'uploaded';
  limit?: number;
  offset?: number;
}

const DETAILS_UNREAD = 'File details could not be read just now';

export const searchPhotos = (photos: ArchivePhoto[], tree: FamilyTreeData, search: PhotoSearch) => {
  const resolver = personResolver(tree);
  const from = parseDateFilter(search.dateFrom, 'dateFrom');
  const to = parseDateFilter(search.dateTo, 'dateTo');
  const words = search.text ? fold(search.text).split(/\s+/).filter(Boolean) : [];
  const tag = search.tag ? fold(search.tag) : '';
  const location = search.location ? fold(search.location) : '';
  const person = search.person ? resolver.find(search.person) || { name: search.person } : undefined;
  const series = search.series ? findSeries(photos, search.series) : undefined;

  const matches = photos.filter(photo => {
    if (person && !resolver.photoIsOf(photo, person)) return false;
    if (series && photo.series?.id !== series.id) return false;
    if (search.needsRescan !== undefined && search.needsRescan !== Boolean(photo.needsRescan)) return false;
    if (tag && !photo.tags.some(value => fold(value) === tag)) return false;
    if (location && !fold(confirmedValue(photo, 'location')).includes(location)) return false;
    if (search.undated !== undefined && search.undated !== !dateRange(confirmedValue(photo, 'dateOfPhoto'))) return false;
    if (from || to) {
      const range = dateRange(confirmedValue(photo, 'dateOfPhoto'));
      if (!range || (from && range[1] < from[0]) || (to && range[0] > to[1])) return false;
    }
    if (search.withoutPeople !== undefined && search.withoutPeople !== (confirmedPeople(photo).length === 0)) return false;
    if (search.withUnnamedFaces !== undefined && search.withUnnamedFaces !== (unnamedFaceCount(photo) > 0)) return false;
    if (search.withPendingSuggestions !== undefined && search.withPendingSuggestions !== hasPendingSuggestions(photo)) return false;
    if (words.length) {
      const haystack = fold([confirmedValue(photo, 'description'), photo.notes, confirmedValue(photo, 'location'), photo.fileName, confirmedValue(photo, 'dateOfPhoto'), ...photo.tags, ...confirmedPeople(photo), ...fileTexts(photo)].filter(Boolean).join(' '));
      if (!words.every(word => haystack.includes(word))) return false;
    }
    return true;
  });

  const sort = search.sort || 'date';
  const byConfirmedDate = (a: ArchivePhoto, b: ArchivePhoto) => comparePhotoDates(
    { dateOfPhoto: confirmedValue(a, 'dateOfPhoto'), uploadDate: a.uploadDate }, { dateOfPhoto: confirmedValue(b, 'dateOfPhoto'), uploadDate: b.uploadDate });
  matches.sort(sort === 'uploaded' ? (a, b) => (b.uploadDate || 0) - (a.uploadDate || 0)
    : sort === 'date_desc' ? (a, b) => {
      const undatedA = !dateRange(confirmedValue(a, 'dateOfPhoto')), undatedB = !dateRange(confirmedValue(b, 'dateOfPhoto'));
      return undatedA !== undatedB ? Number(undatedA) - Number(undatedB) : -byConfirmedDate(a, b);
    } : byConfirmedDate);

  const limit = Math.min(Math.max(search.limit ?? 25, 1), 100);
  const offset = Math.max(search.offset ?? 0, 0);
  const page = matches.slice(offset, offset + limit);
  const notes = [
    ...(person && !('id' in person) ? [`"${search.person}" is not in the family tree; matched photo tags by name only.`] : []),
    ...(photos.some(photo => photo.detailsUnread) ? [`${DETAILS_UNREAD}, so nothing was searched in them.`] : []),
  ];
  return {
    total: matches.length,
    offset,
    returned: page.length,
    ...(offset + page.length < matches.length ? { nextOffset: offset + page.length } : {}),
    ...(notes.length ? { note: notes.join(' ') } : {}),
    photos: page.map(photo => summarizePhoto(photo, resolver)),
  };
};

/** `photos`: the whole archive, to tell which better scan waits for which photo, as the app's Duplicates shows it. */
export const photoDetail = (photo: ArchivePhoto, tree: FamilyTreeData, photos: ArchivePhoto[] = []) => {
  const resolver = personResolver(tree), better = waitingPairs(photos as Photo[]).filter(({ rescan }) => rescan);
  const rescanOf = better.find(({ second }) => second.id === photo.id)?.first.id, waiting = better.filter(({ first }) => first.id === photo.id).map(({ second }) => second.id);
  const faceTag = (tag: FaceTag) => {
    const person = resolver.faceOf(tag, photo), { personId } = person;
    return { name: tag.name, label: resolver.label(person), ...(personId ? { personId } : {}), position: { xPercent: Math.round(tag.x), yPercent: Math.round(tag.y) } };
  };
  const suggestedField = (field: SuggestableField) => {
    if (!isSuggestedValue(photo, field)) return undefined;
    const value = photo.aiMetadata![field]!;
    const unsure = field === 'dateOfPhoto' ? photo.unconfirmed?.date : field === 'location' && photo.unconfirmed?.location;
    return { value: value.value, ...(unsure ? { unsure: true } : {}), basedOnPhotoIds: value.sourcePhotoIds, ...(value.suggestedBy ? { suggestedBy: value.suggestedBy } : {}), ...(value.reason ? { reason: value.reason } : {}) };
  };
  const date = suggestedField('dateOfPhoto'), location = suggestedField('location'), description = suggestedField('description');
  const suggestions = {
    ...(photo.faceTags.some(suggestedFaceTag) ? { faces: photo.faceTags.filter(suggestedFaceTag).map(tag => ({ faceTagId: tag.id, ...faceTag(tag), ...(isUnconfirmedPerson(photo, tag) && !resolver.peopleOn(photo).some(person => person.key === resolver.faceOf(tag, photo).key) ? { unsure: true } : {}), ...(tag.suggestedBy ? { suggestedBy: tag.suggestedBy } : {}) })) } : {}),
    ...(date ? { date } : {}),
    ...(location ? { location } : {}),
    ...(description ? { description } : {}),
  };
  const named = photo.faceTags.filter(tag => !suggestedFaceTag(tag));
  const detailsOf = (scanId: string) => { const details = photo.fileDetails?.[scanId]; return details ? { fileDetails: details } : {}; };
  const unnamedFaces = (photo.detectedFaces || [])
    .filter(face => !photo.faceTags.some(tag => tag.x >= face.x && tag.x <= face.x + face.width && tag.y >= face.y && tag.y <= face.y + face.height))
    .map(face => ({ faceId: face.id, centre: { xPercent: Math.round(face.x + face.width / 2), yPercent: Math.round(face.y + face.height / 2) }, sizePercent: Math.round(Math.max(face.width, face.height)) }));
  return {
    id: photo.id,
    fileName: photo.fileName,
    date: confirmedValue(photo, 'dateOfPhoto') || 'unknown',
    location: confirmedValue(photo, 'location') || null,
    description: confirmedValue(photo, 'description') || null,
    notes: photo.notes?.trim() || null,
    ...(familyUnsureAbout(photo, resolver).length ? { familyUnsureAbout: familyUnsureAbout(photo, resolver) } : {}),
    people: resolver.peopleOn(photo).map(person => ({ name: person.name, label: resolver.label(person), ...(person.personId ? { personId: person.personId } : {}) })),
    faceTags: named.map(faceTag),
    ...(photo.detectedFaceCount !== undefined ? { detectedFaces: photo.detectedFaceCount, unnamedFaces: unnamedFaceCount(photo) } : {}),
    ...(unnamedFaces.length ? { facesWithoutTag: unnamedFaces } : {}),
    tags: photo.tags,
    ...(photo.series ? { series: seriesOf(photo.series) } : {}),
    needsRescan: Boolean(photo.needsRescan),
    ...(rescanOf ? { rescanOf } : {}), ...(waiting.length ? { betterScansWaiting: waiting } : {}),
    ...(photo.detailsUnread ? { note: `${DETAILS_UNREAD}. This does not mean that there are none; try again later.` } : {}),
    ...detailsOf(shownScanId(photo)),
    // Never their addresses, which carry access tokens.
    ...(photo.otherScans?.length ? { otherScans: photo.otherScans.map(({ id, fileName, width, height, needsRescan }) => ({ scanId: id, fileName, width, height, needsRescan: Boolean(needsRescan), ...detailsOf(id) })) } : {}),
    ...(Object.keys(suggestions).length ? { unconfirmedAiSuggestions: suggestions } : {}),
    images: {
      thumbnail: !!photo.thumbnailUrl,
      restored: !!photo.restoredUrl,
      original: !!photo.originalUrl,
      ...(photo.thumbnailSource ? { thumbnailMadeFrom: photo.thumbnailSource } : {}),
    },
    uploaded: photo.uploadDate ? new Date(photo.uploadDate).toISOString().slice(0, 10) : null,
  };
};

// ---------- people and the family tree ----------

interface Kin { parents: Set<string>; children: Set<string>; partners: Set<string> }

const kinship = (tree: FamilyTreeData): Map<string, Kin> => {
  const kin = new Map(tree.people.map(person => [person.id, { parents: new Set<string>(), children: new Set<string>(), partners: new Set<string>() }]));
  for (const family of tree.families) {
    for (const parentId of family.parentIds) {
      for (const childId of family.childIds) { kin.get(childId)?.parents.add(parentId); kin.get(parentId)?.children.add(childId); }
      for (const otherId of family.parentIds) if (otherId !== parentId) kin.get(parentId)?.partners.add(otherId);
    }
  }
  return kin;
};

/** Relationship of every person as seen from `viewerId` (default: the tree's starting person). */
export const relationshipLabels = (tree: FamilyTreeData, viewerId?: string) =>
  getFamilyRelationshipLabels(viewerId ? { ...tree, rootId: viewerId } : tree, 'en');

const lifeSpan = (person: FamilyTreePerson) => ({
  label: personLabel(person),
  ...(person.birthDate ? { born: person.birthDate } : {}),
  ...(person.deathDate ? { died: person.deathDate } : {}),
  ...(person.living ? { living: true } : {}),
});

const photoCounts = (photos: ArchivePhoto[], tree: FamilyTreeData) => {
  const resolver = personResolver(tree);
  const counts = new Map(tree.people.map(person => [person.id, 0]));
  for (const photo of photos) for (const { personId } of resolver.peopleOn(photo)) if (personId) counts.set(personId, counts.get(personId)! + 1);
  return counts;
};

export const listPeople = (photos: ArchivePhoto[], tree: FamilyTreeData, options: { query?: string } = {}) => {
  const labels = relationshipLabels(tree);
  const counts = photoCounts(photos, tree);
  const query = options.query ? fold(options.query) : '';
  const inTree = tree.people
    .filter(person => !query || fold([person.name, person.maidenName, person.descriptionName].filter(Boolean).join(' ')).includes(query))
    .map(person => ({
      id: person.id,
      name: person.name,
      ...lifeSpan(person),
      relationship: labels.get(person.id),
      photoCount: counts.get(person.id) || 0,
    }))
    .sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name));

  // Names tagged on photos that have no card in the family tree.
  const resolver = personResolver(tree);
  const untracked = new Map<string, { name: string; photoCount: number }>();
  for (const photo of photos) for (const { key, name, personId } of resolver.peopleOn(photo)) {
    if (personId || (query && !fold(name).includes(query))) continue;
    const entry = untracked.get(key) || { name, photoCount: 0 };
    entry.photoCount++;
    untracked.set(key, entry);
  }
  const owner = tree.rootId ? tree.people.find(person => person.id === tree.rootId) : undefined;
  return {
    seenFrom: owner ? { id: owner.id, name: owner.name } : null,
    people: inTree,
    taggedButNotInTree: [...untracked.values()].sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name)),
  };
};

export const personDetail = (photos: ArchivePhoto[], tree: FamilyTreeData, reference: string, options: { relativeTo?: string; photoLimit?: number } = {}) => {
  const resolver = personResolver(tree);
  const person = resolver.find(reference);
  if (!person) throw new Error(`No person "${reference}" in the family tree. Use list_people to see who is there.`);
  const kin = kinship(tree).get(person.id)!;
  const brief = (id: string) => {
    const other = resolver.byId.get(id);
    return other ? { id, name: other.name, ...lifeSpan(other) } : { id, name: '(missing)' };
  };
  const siblings = new Set<string>();
  for (const parentId of kin.parents) for (const childId of kinship(tree).get(parentId)?.children || []) if (childId !== person.id) siblings.add(childId);

  let relativeTo: { person: string; relationship: string } | undefined;
  if (options.relativeTo) {
    const viewer = resolver.find(options.relativeTo);
    if (!viewer) throw new Error(`No person "${options.relativeTo}" in the family tree.`);
    const label = relationshipLabels(tree, viewer.id).get(person.id) || '';
    relativeTo = { person: viewer.name, relationship: label.replace('Not connected to you', 'Not connected') };
  }

  const theirPhotos = photos.filter(photo => resolver.photoIsOf(photo, person)).sort(comparePhotoDates);
  const suggestedOnly = photos.filter(photo => !resolver.photoIsOf(photo, person) && resolver.photoIsOf(photo, person, true));
  const years = theirPhotos.map(photo => dateRange(confirmedValue(photo, 'dateOfPhoto'))).filter(Boolean).map(range => Math.floor(range![0] / 10000));
  const maiden = getFamilyMaidenNames(tree).get(person.id)?.display;
  const limit = Math.min(Math.max(options.photoLimit ?? 20, 0), 100);

  return {
    id: person.id,
    name: person.name,
    ...(person.firstName ? { firstName: person.firstName } : {}),
    ...(person.lastName ? { lastName: person.lastName } : {}),
    ...(maiden ? { maidenName: maiden } : {}),
    ...(person.descriptionName ? { nameUsedInCaptions: person.descriptionName } : {}),
    ...lifeSpan(person),
    ...(person.relationshipGender ? { gender: person.relationshipGender } : {}),
    places: getPersonLocations(person),
    relationship: relationshipLabels(tree).get(person.id),
    ...(relativeTo ? { relationshipAsSeenFrom: relativeTo } : {}),
    parents: [...kin.parents].map(brief),
    partners: [...kin.partners].map(brief),
    siblings: [...siblings].map(brief),
    children: [...kin.children].map(brief),
    photos: {
      count: theirPhotos.length,
      ...(years.length ? { years: `${Math.min(...years)}–${Math.max(...years)}` } : {}),
      undated: theirPhotos.length - years.length,
      ...(suggestedOnly.length ? { unconfirmedSuggestedCount: suggestedOnly.length } : {}),
      ...(person.avatarPhotoId ? { portraitPhotoId: person.avatarPhotoId } : {}),
      earliestFirst: theirPhotos.slice(0, limit).map(photo => summarizePhoto(photo, resolver)),
    },
  };
};

export const familyTreeView = (photos: ArchivePhoto[], tree: FamilyTreeData, options: { focus?: string; steps?: number } = {}) => {
  const resolver = personResolver(tree);
  const kin = kinship(tree);
  let included = new Set(tree.people.map(person => person.id));
  let focus: FamilyTreePerson | undefined;
  if (options.focus) {
    focus = resolver.find(options.focus);
    if (!focus) throw new Error(`No person "${options.focus}" in the family tree.`);
    const steps = Math.min(Math.max(options.steps ?? 2, 1), 10);
    const distance = new Map([[focus.id, 0]]);
    const queue = [focus.id];
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      if (distance.get(id)! >= steps) continue;
      const links = kin.get(id)!;
      for (const next of [...links.parents, ...links.children, ...links.partners]) {
        if (distance.has(next) || !kin.has(next)) continue;
        distance.set(next, distance.get(id)! + 1);
        queue.push(next);
      }
    }
    included = new Set(distance.keys());
  }
  const labels = relationshipLabels(tree);
  const counts = photoCounts(photos, tree);
  const name = (id: string) => { const person = resolver.byId.get(id); return person ? personLabel(person) : id; };
  return {
    seenFrom: tree.rootId ? name(tree.rootId) : null,
    ...(focus ? { focus: focus.name, steps: Math.min(Math.max(options.steps ?? 2, 1), 10) } : {}),
    peopleCount: included.size,
    people: tree.people.filter(person => included.has(person.id)).map(person => ({
      id: person.id,
      name: person.name,
      ...lifeSpan(person),
      relationship: labels.get(person.id),
      photoCount: counts.get(person.id) || 0,
    })),
    families: tree.families
      .filter(family => [...family.parentIds, ...family.childIds].some(id => included.has(id)))
      .map(family => ({ parents: family.parentIds.map(name), children: family.childIds.map(name) })),
  };
};

// ---------- overview ----------

const top = (values: string[], count: number) => {
  const tally = new Map<string, { value: string; count: number }>();
  for (const value of values) {
    const key = fold(value);
    if (!key) continue;
    const entry = tally.get(key) || { value, count: 0 };
    entry.count++;
    tally.set(key, entry);
  }
  return [...tally.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)).slice(0, count);
};

export const archiveOverview = (photos: ArchivePhoto[], tree: FamilyTreeData, sourceDescription: string) => {
  const decades = new Map<string, number>();
  let earliest = Infinity, latest = -Infinity;
  for (const photo of photos) {
    const range = dateRange(confirmedValue(photo, 'dateOfPhoto'));
    if (!range) continue;
    const year = Math.floor(range[0] / 10000);
    earliest = Math.min(earliest, year); latest = Math.max(latest, year);
    const decade = `${Math.floor(year / 10) * 10}s`;
    decades.set(decade, (decades.get(decade) || 0) + 1);
  }
  const undated = photos.filter(photo => !dateRange(confirmedValue(photo, 'dateOfPhoto'))).length;
  const owner = tree.rootId ? tree.people.find(person => person.id === tree.rootId) : undefined;
  return {
    source: sourceDescription,
    photos: photos.length,
    familyTree: { people: tree.people.length, families: tree.families.length, seenFrom: owner?.name ?? null },
    dates: {
      dated: photos.length - undated,
      undated,
      ...(Number.isFinite(earliest) ? { earliestYear: earliest, latestYear: latest } : {}),
      byDecade: Object.fromEntries([...decades].sort(([a], [b]) => a.localeCompare(b))),
    },
    gaps: {
      withoutPeople: photos.filter(photo => confirmedPeople(photo).length === 0).length,
      withUnnamedFaces: photos.filter(photo => unnamedFaceCount(photo) > 0).length,
      withoutLocation: photos.filter(photo => !confirmedValue(photo, 'location')).length,
      withoutDescription: photos.filter(photo => !confirmedValue(photo, 'description')).length,
      withPendingAiSuggestions: photos.filter(hasPendingSuggestions).length,
    },
    restored: photos.filter(photo => !!photo.restoredUrl).length,
    topPeople: top(photos.flatMap(confirmedPeople), 15).map(({ value, count }) => ({ name: value, photos: count })),
    topLocations: top(photos.map(photo => confirmedValue(photo, 'location')), 15).map(({ value, count }) => ({ location: value, photos: count })),
    topTags: top(photos.flatMap(photo => photo.tags), 15).map(({ value, count }) => ({ tag: value, photos: count })),
  };
};
