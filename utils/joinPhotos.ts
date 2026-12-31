import type { AiMetadataValue, FaceTag, Photo, ScanMatch, ScanRef } from '../types';
import { sameValue } from './photoChanges';
import { isAiMetadata } from '../components/AiSuggestionBadge';
import { isPartialDate } from './partialDates';
import { isSamePerson, isUnconfirmedPerson, personNameKey } from './people';
import type { Point } from './restoredFrame';
import { holds, middleOf, placeBox, placePoint, type FaceBox } from './scanPlacement';

// What two photos of one print become. `kept` is the photo whose scan is shown; it is 'first' in the match.
// Nothing may be lost here that no rule drops and the owner was not shown.

export type JoinField = 'dateOfPhoto' | 'location' | 'description' | 'notes' | 'series';
export interface FaceConflict { keptTagId: string; removedTagId: string }
/** What has no place on the kept scan: tags of people who have none there either, and how many "not this person". */
export interface JoinQuestions { fields: JoinField[]; faces: FaceConflict[]; unplaced: FaceTag[]; unplacedRejections: number }
/** Faces by the removed photo's tag. 'both' is for description and notes. */
export interface JoinChoices { fields: Partial<Record<JoinField, 'kept' | 'removed' | 'both'>>; faces: Record<string, 'kept' | 'removed'> }

type Person = { name: string; personId?: string };
type Rejected = NonNullable<Photo['rejectedFaces']>[number];
/** The first of each. */
const unique = <T>(items: T[], key: (item: T) => unknown = item => item): T[] => {
  const seen = new Set<unknown>();
  return items.filter(item => !seen.has(key(item)) && seen.add(key(item)));
};
/** An empty list or group says as much as none: which of them is stored depends on how it was emptied. */
export const filled = (value: unknown) => typeof value === 'object' && value && !Object.keys(value).length ? undefined : value;
const alreadyJoined = (kept: Photo, removed: Photo) => Boolean(kept.mergedIds?.includes(removed.id));
/** When one of the two was added as a better scan of the other: that other one. The better scan gives only the picture; what the family entered is on the old photo. */
export const oldPhoto = (one: Photo, other: Photo): Photo | undefined => {
  const isBetter = (photo: Photo, of: Photo) => Boolean(photo.rescanOf && (photo.rescanOf === of.id || of.mergedIds?.includes(photo.rescanOf)));
  return isBetter(one, other) === isBetter(other, one) ? undefined : isBetter(one, other) ? other : one;
};

// --- Date, place, description, notes, series

const TEXT_FIELDS = ['dateOfPhoto', 'location', 'description', 'notes'] as const;
type TextField = typeof TEXT_FIELDS[number];
export const plain = (value?: string) => (value || '').normalize('NFC').replace(/\r\n?/g, '\n').trim();
/** Whether `part` is in the text, as whole lines. */
export const hasText = (text: string | undefined, part: string | undefined) => !plain(part) || `\n${plain(text)}\n`.includes(`\n${plain(part)}\n`);
/** Both texts, or the longer one when the other is in it: nothing is lost, and nothing is there twice. */
export const joinTwoTexts = (kept: string | undefined, removed: string | undefined) => hasText(kept, removed) ? kept : hasText(removed, kept) ? removed : `${plain(kept)}\n\n${plain(removed)}`;
const isSuggested = (photo: Photo, field: TextField) => field !== 'notes' && isAiMetadata(photo, field);

/** Whose value stays; 'ask' when both have one and neither rule decides. */
const decide = (kept: Photo, removed: Photo, field: JoinField): 'kept' | 'removed' | 'ask' => {
  if (field === 'series') return !removed.series || kept.series?.id === removed.series.id ? 'kept' : kept.series ? 'ask' : 'removed';
  const [mine, other] = [plain(kept[field]), plain(removed[field])];
  if (!mine || !other) return other ? 'removed' : 'kept';
  // What the family entered goes before what an AI suggested, also when both say the same.
  if (isSuggested(kept, field) !== isSuggested(removed, field)) return isSuggested(kept, field) ? 'removed' : 'kept';
  return mine === other ? 'kept' : 'ask';
};

const isMorePrecise = (date: string, than: string) => isPartialDate(date) && isPartialDate(than) && date.startsWith(`${than}-`);

export const preselected = (kept: Photo, removed: Photo, fields: JoinField[], old = oldPhoto(kept, removed)): JoinChoices['fields'] => Object.fromEntries(fields.map(field => [field,
  old && field !== 'notes' ? old === kept ? 'kept' : 'removed' : field === 'description' || field === 'notes' ? hasText(kept[field], removed[field]) ? 'kept' : hasText(removed[field], kept[field]) ? 'removed' : 'both' : field === 'dateOfPhoto' && isMorePrecise(plain(removed.dateOfPhoto), plain(kept.dateOfPhoto)) ? 'removed' : 'kept']));

const joinSuggestions = (value: string, one: AiMetadataValue, other: AiMetadataValue): AiMetadataValue => {
  const reason = unique([one.reason, other.reason].filter(Boolean)).join('\n'), suggestedBy = one.suggestedBy || other.suggestedBy;
  return { value, sourcePhotoIds: unique([...one.sourcePhotoIds || [], ...other.sourcePhotoIds || []]), ...(suggestedBy ? { suggestedBy } : {}), ...(reason ? { reason } : {}) };
};

const joinTexts = (kept: Photo, removed: Photo, choices: JoinChoices['fields']): Pick<Photo, TextField | 'aiMetadata'> => {
  const result: Pick<Photo, TextField | 'aiMetadata'> = { dateOfPhoto: kept.dateOfPhoto, description: kept.description };
  const aiMetadata: NonNullable<Photo['aiMetadata']> = {};
  for (const field of TEXT_FIELDS) {
    const rule = decide(kept, removed, field), side = rule === 'ask' ? choices[field] ?? preselected(kept, removed, [field])[field] : rule;
    const both = side === 'both' && (field === 'description' || field === 'notes'), from = side === 'removed' ? removed : kept;
    const value = both ? joinTwoTexts(kept[field], removed[field]) : from[field];
    if (value !== undefined) result[field] = value;
    if (field === 'notes') continue;
    const [mine, other] = [kept.aiMetadata?.[field], removed.aiMetadata?.[field]];
    // Two suggestions that were put together were still not read by anybody.
    const suggestion = !plain(value) ? mine ?? other : !isSuggested(from, field) ? undefined : both ? joinSuggestions(value!, mine!, other!) : from.aiMetadata![field];
    if (suggestion) aiMetadata[field] = suggestion;
  }
  return Object.keys(aiMetadata).length ? { ...result, aiMetadata } : result;
};

/** A value is uncertain when everybody who entered it was unsure; the file of a better scan makes nothing certain or uncertain that the old photo has, too. */
const isUnsure = (value: string | undefined, field: 'dateOfPhoto' | 'location', photos: Photo[], old?: Photo): boolean => {
  const holders = photos.filter(photo => plain(value) && plain(photo[field]) === plain(value)), entered = holders.filter(photo => !isSuggested(photo, field));
  const all = entered.length ? entered : holders, sources = old && all.includes(old) ? [old] : all;
  return sources.length > 0 && sources.every(photo => photo.unconfirmed?.[field === 'dateOfPhoto' ? 'date' : 'location']);
};

const joinSeries = (kept: Photo, removed: Photo, choice: JoinChoices['fields']['series']): Photo['series'] => {
  const rule = decide(kept, removed, 'series');
  if ((rule === 'ask' ? choice : rule) === 'removed') return removed.series;
  return kept.series && removed.series?.id === kept.series.id && removed.series.cover ? { ...kept.series, cover: true } : kept.series;
};

// --- People

const tagsOf = (photo: Photo) => photo.faceTags || [];
/** Entries that may carry a tree id. That of a suggested tag is a guess: a bare name set by hand means that nobody has chosen between namesakes. */
const byHand = (photo: Photo): Person[] => [...tagsOf(photo).filter(tag => !tag.aiSuggested), ...(photo.unconfirmed?.people || [])];
const idsAmong = (entries: Person[], name: string) => unique(entries.filter(entry => entry.personId && personNameKey(entry.name) === personNameKey(name)).map(entry => entry.personId!));
const idsOf = (photo: Photo, name: string) => idsAmong(byHand(photo), name);
/** Tree ids of which the photo does not say whose name they belong to. */
const looseIds = (photo: Photo) => (photo.personIds || []).filter(id => !byHand(photo).some(entry => entry.personId === id));

/** Name keys of the people that are there by hand, not only because of a suggested tag. */
const confirmedNames = (photo: Photo): Set<string> => {
  const suggested = new Set(tagsOf(photo).filter(tag => tag.aiSuggested && tag.aiAddedPerson).map(tag => personNameKey(tag.name)));
  return new Set([...(photo.people || []).map(personNameKey).filter(name => !suggested.has(name)), ...tagsOf(photo).filter(tag => !tag.aiSuggested).map(tag => personNameKey(tag.name))]);
};

/**
 * Writes tree ids on the tags and marks without one where the photo leaves no doubt. Between the ids
 * of both photos, a bare name could no longer be told from a namesake.
 */
const withKnownIds = (photo: Photo): Photo => {
  const loose = looseIds(photo), names = unique([...confirmedNames(photo), ...byHand(photo).map(({ name }) => personNameKey(name))]);
  const known = <T extends Person>(entry: T): T => {
    // Beside other names, a loose id may belong to a second person with one of those names.
    const ids = idsOf(photo, entry.name), possible = ids.length ? [...ids, ...loose] : names.length === 1 && names[0] === personNameKey(entry.name) ? loose : [];
    return entry.personId || possible.length !== 1 ? entry : { ...entry, personId: possible[0] };
  };
  return { ...photo, faceTags: tagsOf(photo).map(known), ...(photo.unconfirmed?.people ? { unconfirmed: { ...photo.unconfirmed, people: photo.unconfirmed.people.map(known) } } : {}) };
};

/**
 * Someone who was renamed on one of the photos only gets the kept photo's name, or they would count twice. Only ids that are
 * written beside a name count here: with a wrong guess, a name would be lost, while counting twice is seen and easily put right.
 */
const withNamesOf = (kept: Photo, photo: Photo): Photo => {
  const names = new Map([...tagsOf(kept), ...byHand(kept)].filter(entry => entry.personId).map(entry => [entry.personId!, entry.name]));
  const rename = <T extends Person>(entry: T): T => ({ ...entry, name: entry.personId && names.get(entry.personId) || entry.name });
  const confirmed = confirmedNames(photo), loose = looseIds(photo);
  const people = (photo.people || []).map(name => {
    const ids = confirmed.has(personNameKey(name)) ? [...idsOf(photo, name), ...loose] : idsAmong(tagsOf(photo), name);
    return ids.length === 1 && idsAmong([...tagsOf(photo), ...byHand(photo)], name).includes(ids[0]) && names.get(ids[0]) || name;
  });
  return { ...photo, people, faceTags: tagsOf(photo).map(rename), ...(photo.unconfirmed?.people ? { unconfirmed: { ...photo.unconfirmed, people: photo.unconfirmed.people.map(rename) } } : {}) };
};

/** Whether the photo has this person by hand and without a doubt. */
const isCertain = (photo: Photo, person: Person): boolean => {
  if (isUnconfirmedPerson(photo, person)) return false;
  if (person.personId && photo.personIds?.includes(person.personId) || tagsOf(photo).some(tag => !tag.aiSuggested && isSamePerson(tag, person))) return true;
  // The name alone may mean a namesake.
  return confirmedNames(photo).has(personNameKey(person.name)) && !(person.personId && (idsOf(photo, person.name).length || looseIds(photo).length));
};

const joinPeople = (kept: Photo, removed: Photo, faceTags: FaceTag[], unplaced: FaceTag[]): Pick<Photo, 'people' | 'personIds' | 'taggedAt'> & { unsure: Person[] } => {
  const confirmed = new Set([...confirmedNames(kept), ...confirmedNames(removed)]), handTags = [...tagsOf(kept), ...tagsOf(removed)].filter(tag => !tag.aiSuggested);
  const suggested = unplaced.filter(tag => tag.aiSuggested), stays = new Set([...faceTags, ...suggested].map(tag => personNameKey(tag.name)));
  // A suggested name goes with its tag; everybody else stays, also when their tag does not.
  const people = unique([...(kept.people || []), ...(removed.people || []), ...handTags.map(({ name }) => name), ...suggested.map(({ name }) => name)], personNameKey)
    .filter(name => confirmed.has(personNameKey(name)) || stays.has(personNameKey(name)));
  // Suggested people who are nowhere else: not by hand, where a name without an id stays without one, and not on another tag.
  const onlySuggested = suggested.filter(tag => ![kept, removed].some(photo => isCertain(photo, tag) || confirmedNames(photo).has(personNameKey(tag.name)) && !idsOf(photo, tag.name).length)
    && !faceTags.some(other => isSamePerson(other, tag)));
  const personIds = unique([...(kept.personIds || []), ...(removed.personIds || []), ...[...handTags, ...onlySuggested].flatMap(tag => tag.personId || [])]);

  const unsure: Person[] = [];
  const add = ({ name, personId }: Person) => {
    const known = unsure.findIndex(entry => isSamePerson(entry, { name, personId }));
    if (known < 0) unsure.push({ name, ...(personId ? { personId } : {}) }); else if (personId) unsure[known] = { ...unsure[known], personId };
  };
  for (const [photo, other] of [[kept, removed], [removed, kept]]) for (const person of photo.unconfirmed?.people || []) if (!isCertain(other, person)) add(person);
  // Without their tag, nothing else would say that they were only suggested.
  onlySuggested.forEach(add);

  const taggedAt = { ...kept.taggedAt };
  for (const [key, time] of Object.entries(removed.taggedAt || {})) taggedAt[key] = Math.max(time, taggedAt[key] ?? 0);
  return { people, ...(personIds.length ? { personIds } : {}), ...(Object.keys(taggedAt).length ? { taggedAt } : {}), unsure };
};

// --- Faces

/** faceTags and rejectedFaces after the shown scan changed; those without a place are left out. */
export const movePhotoPositions = (photo: Photo, match: ScanMatch, from: 'first' | 'second'): Pick<Photo, 'faceTags' | 'rejectedFaces'> => {
  const move = <T extends Point>(items: T[]): T[] => items.flatMap(item => { const point = placePoint(item, match, from); return point ? [{ ...item, ...point }] : []; });
  return { faceTags: move(tagsOf(photo)), ...(photo.rejectedFaces ? { rejectedFaces: move(photo.rejectedFaces) } : {}) };
};

/**
 * What changes in the details of a photo that shows another scan from now on; `match` has the present one first. Without a
 * match every position stays as it is. A person whose tag has no place on the new scan stays on the photo.
 */
export const movedToScan = (photo: Photo, match: ScanMatch | null): Partial<Photo> => {
  if (!match) return {};
  const moved = movePhotoPositions(photo, match, 'first'), unplaced = tagsOf(photo).filter(tag => !placePoint(tag, match, 'first'));
  if (!unplaced.length) return moved;
  const { unsure, ...people } = joinPeople({ ...photo, people: [], personIds: [], faceTags: [], taggedAt: undefined, unconfirmed: undefined }, photo, moved.faceTags, unplaced);
  return { ...moved, ...people, ...(unsure.length ? { unconfirmed: { ...photo.unconfirmed, people: unsure } } : {}) };
};

const NEAR = 4; // percent; for a face that was not detected
const faceAt = (faces: FaceBox[], point: Point): FaceBox | undefined => {
  const far = (face: FaceBox) => { const { x, y } = middleOf(face); return Math.hypot((x - point.x) / face.width, (y - point.y) / face.height); };
  return faces.filter(face => holds(face, point)).sort((a, b) => far(a) - far(b))[0];
};
/** How far apart two points on one face are, 0 to 1; null when they are on different faces. The first list that knows a face there counts. */
const distanceOnFace = (one: Point, other: Point, detected: FaceBox[][]): number | null => {
  let distance = Math.hypot(one.x - other.x, one.y - other.y) / NEAR;
  for (const faces of detected) {
    const [a, b] = [faceAt(faces, one), faceAt(faces, other)], face = a ?? b;
    if (!face) continue;
    if (a && b && a !== b) return null;
    // Percent of the width and of the height are different lengths, so each is compared with its own side of the face.
    distance = 2 * Math.hypot((one.x - other.x) / face.width, (one.y - other.y) / face.height);
    break;
  }
  return distance < 1 ? distance : null;
};

interface PlacedFaces { mine: FaceTag[]; others: FaceTag[]; rejected: Rejected[]; unplaced: FaceTag[]; unplacedRejections: number; detected: FaceBox[][] }
/** The faces of both photos on the kept scan: `mine` are the kept photo's tags, `others` the removed one's. */
const placeFaces = (kept: Photo, removed: Photo, match: ScanMatch | null): PlacedFaces => {
  const rejections = removed.rejectedFaces || [];
  if (!match) return { mine: tagsOf(kept), others: [], rejected: [], unplaced: tagsOf(removed), unplacedRejections: rejections.length, detected: [] };
  const { faceTags, rejectedFaces: rejected = [] } = movePhotoPositions(removed, match, 'second');
  const detected = [kept.faceRecognition?.faces || [], (removed.faceRecognition?.faces || []).flatMap(face => placeBox(face, match, 'second') || [])];
  // Somebody looked at this face and said no, which counts more than a suggestion on the other copy.
  const without = (tags: FaceTag[], refused: Rejected[]) => tags.filter(tag => !tag.aiSuggested || !refused.some(face => isSamePerson(face, tag) && distanceOnFace(face, tag, detected) !== null));
  return { mine: without(tagsOf(kept), rejected), others: without(faceTags, kept.rejectedFaces || []), rejected, detected,
    unplaced: tagsOf(removed).filter(tag => !placePoint(tag, match, 'second')), unplacedRejections: rejections.length - rejected.length };
};

interface SharedFace { kept: FaceTag; removed: FaceTag; same: boolean }
/** Which tags of the two photos are on one face: first those that agree, then the closest. A face with different people is in one pair at most. */
const sharedFaces = ({ mine, others, detected }: PlacedFaces): SharedFace[] => {
  const close = mine.flatMap(tag => others.flatMap(other => {
    const distance = distanceOnFace(tag, other, detected);
    return distance === null ? [] : [{ kept: tag, removed: other, same: isSamePerson(tag, other), distance }];
  })).sort((a, b) => Number(b.same) - Number(a.same) || a.distance - b.distance);
  const pairs: SharedFace[] = [];
  for (const { distance: _, ...pair } of close) {
    // A tag without a tree id agrees with every namesake, but is only one of them.
    const taken = pairs.some(({ kept, removed }) => removed === pair.removed || kept === pair.kept && !(pair.same && isSamePerson(removed, pair.removed)));
    if (!taken) pairs.push(pair);
  }
  return pairs;
};
const isConflict = ({ kept, removed, same }: SharedFace) => !same && Boolean(kept.aiSuggested) === Boolean(removed.aiSuggested);

const joinFaceTags = (kept: Photo, removed: Photo, placed: PlacedFaces, choices: JoinChoices['faces']): FaceTag[] => {
  const mine = new Map(placed.mine.map(tag => [tag, tag] as const)), others = new Set(placed.others);
  for (const pair of sharedFaces(placed)) {
    if (pair.same) {
      // The kept photo's position was set on this very scan.
      const { aiSuggested, aiAddedPerson, suggestedBy, personId: own, ...tag } = mine.get(pair.kept)!, { personId: other, aiSuggested: otherSuggested } = pair.removed;
      // A tag set by hand never gets a suggested tree id: without one, nobody has chosen between namesakes.
      const personId = Boolean(aiSuggested) === Boolean(otherSuggested) ? own || other : aiSuggested ? other : own;
      const suggestion = { ...(aiSuggested ? { aiSuggested } : {}), ...(aiAddedPerson ? { aiAddedPerson } : {}), ...(suggestedBy ? { suggestedBy } : {}) };
      mine.set(pair.kept, { ...tag, ...(personId ? { personId } : {}), ...(otherSuggested ? suggestion : {}) });
      others.delete(pair.removed);
      continue;
    }
    // Without an answer both stay: better two tags on a face than a name that nobody saw go.
    const winner = isConflict(pair) ? choices[pair.removed.id] : pair.kept.aiSuggested ? 'removed' : 'kept';
    if (winner === 'kept') others.delete(pair.removed); else if (winner === 'removed') mine.delete(pair.kept);
  }
  const used = new Set(tagsOf(kept).map(tag => tag.id)), confirmed = new Set([...confirmedNames(kept), ...confirmedNames(removed)]);
  // A scan that was once made a photo of its own has tags with the same ids.
  return [...mine.values(), ...[...others].map(tag => used.has(tag.id) ? { ...tag, id: `${tag.id}-${removed.id}` } : tag)].map(tag => {
    if (!tag.aiAddedPerson || !confirmed.has(personNameKey(tag.name))) return tag;
    // Taking the suggestion back must not take away someone the family entered.
    const { aiAddedPerson: _, ...rest } = tag;
    return rest;
  });
};

const joinRejected = (kept: Photo, { rejected, detected }: PlacedFaces): Rejected[] => {
  const mine = kept.rejectedFaces || [];
  return [...mine, ...rejected.filter(face => !mine.some(other => isSamePerson(other, face) && distanceOnFace(other, face, detected) !== null))];
};

// --- The whole photo

/** Both photos with their people written the same way: as on the kept photo, or on the old one when the other is a better scan of it. */
const comparable = (kept: Photo, removed: Photo): [Photo, Photo] => oldPhoto(kept, removed) === removed
  ? [withKnownIds(withNamesOf(removed, kept)), withKnownIds(removed)] : [withKnownIds(kept), withKnownIds(withNamesOf(kept, removed))];

export const joinQuestions = (kept: Photo, removed: Photo, match: ScanMatch | null): JoinQuestions => {
  if (alreadyJoined(kept, removed)) return { fields: [], faces: [], unplaced: [], unplacedRejections: 0 };
  const [first, second] = comparable(kept, removed), placed = placeFaces(first, second, match);
  // Whoever has a tag on the kept photo loses nothing, unless that one is only suggested.
  const lost = new Set(placed.unplaced.filter(tag => !placed.mine.some(own => isSamePerson(own, tag) && (!own.aiSuggested || tag.aiSuggested))).map(tag => tag.id));
  return {
    fields: ([...TEXT_FIELDS, 'series'] as const).filter(field => decide(kept, removed, field) === 'ask'),
    faces: sharedFaces(placed).filter(isConflict).map(pair => ({ keptTagId: pair.kept.id, removedTagId: pair.removed.id })),
    unplaced: tagsOf(removed).filter(tag => lost.has(tag.id)), unplacedRejections: placed.unplacedRejections,
  };
};

/** `scans`: the removed photo's scan and its other ones, already with their addresses in the kept photo. Joining the same photo again changes nothing. */
export const joinPhotos = (kept: Photo, removed: Photo, match: ScanMatch | null, choices: JoinChoices, scans: ScanRef[]): Photo => {
  if (alreadyJoined(kept, removed)) return kept;
  const [first, second] = comparable(kept, removed), placed = placeFaces(first, second, match);
  const faceTags = joinFaceTags(first, second, placed, choices.faces), rejectedFaces = joinRejected(first, placed);
  const { unsure, ...people } = joinPeople(first, second, faceTags, placed.unplaced);
  const old = oldPhoto(kept, removed), texts = joinTexts(kept, removed, choices.fields), series = joinSeries(kept, removed, choices.fields.series);
  const unconfirmed: Photo['unconfirmed'] = {
    ...(isUnsure(texts.dateOfPhoto, 'dateOfPhoto', [kept, removed], old) ? { date: true } : {}),
    ...(isUnsure(texts.location, 'location', [kept, removed], old) ? { location: true } : {}), ...(unsure.length ? { people: unsure } : {}),
  };
  const separateFrom = unique([...(kept.separateFrom || []), ...(removed.separateFrom || [])]).filter(id => id !== kept.id && id !== removed.id);
  // What was declined about series, unless it contradicts what the joined photo has.
  const notInSeries = unique([...(kept.notInSeries || []), ...(removed.notInSeries || [])]).filter(id => id !== series?.id);
  const notWith = unique([...(kept.notWith || []), ...(removed.notWith || [])]).filter(id => id !== kept.id && id !== removed.id);
  const declined = old === removed ? { ...kept.notFromSeries, ...removed.notFromSeries } : { ...removed.notFromSeries, ...kept.notFromSeries };
  if (declined.date === texts.dateOfPhoto) delete declined.date;
  if (declined.location === texts.location) delete declined.location;
  const otherScans = unique([...(kept.otherScans || []), ...scans], scan => scan.id);

  // What the other photo is a better scan of is taken over now, as nobody knows it once that one is deleted. Otherwise a mark that
  // names the other photo stays until then (withoutOwnRescan): when the join is taken back, the two are a pair again.
  const inKept = new Set([kept.id, ...kept.mergedIds || []]), nowJoined = new Set([...inKept, removed.id, ...removed.mergedIds || []]);
  const [mine, others] = [kept, removed].map(photo => photo.rescanOf && !inKept.has(photo.rescanOf) ? photo.rescanOf : undefined);
  const rescanOf = mine && !nowJoined.has(mine) ? mine : others && !nowJoined.has(others) ? others : mine;

  // Everything about the shown scan stays the kept photo's: images, file name, revision, enhanced version, needsRescan, and what was computed from it.
  const { autoSuggestions: _auto, aiMetadata: _ai, unconfirmed: _unsure, series: _series, separateFrom: _separate, notInSeries: _notIn, notWith: _notWith, notFromSeries: _notFrom, rescanOf: _rescan, ...own } = kept;
  return {
    ...own, ...texts, ...people, faceTags,
    ...(kept.rejectedFaces || rejectedFaces.length ? { rejectedFaces } : {}),
    tags: unique([...(kept.tags || []), ...(removed.tags || [])]),
    uploadDate: Math.min(kept.uploadDate, removed.uploadDate),
    mergedIds: unique([...(kept.mergedIds || []), ...(removed.mergedIds || []), removed.id]).filter(id => id !== kept.id),
    ...(series ? { series } : {}), ...(Object.keys(unconfirmed).length ? { unconfirmed } : {}),
    ...(notInSeries.length ? { notInSeries } : {}), ...(notWith.length ? { notWith } : {}), ...(Object.keys(declined).length ? { notFromSeries: declined } : {}),
    ...(separateFrom.length ? { separateFrom } : {}), ...(rescanOf ? { rescanOf } : {}), ...(otherScans.length ? { otherScans } : {}),
  };
};

/** The joined photo once the other one is gone: it is no better scan of itself. */
export const withoutOwnRescan = (photo: Photo): Photo => {
  if (!photo.rescanOf || photo.rescanOf !== photo.id && !photo.mergedIds?.includes(photo.rescanOf)) return photo;
  const { rescanOf: _, ...rest } = photo;
  return rest;
};

/** The joined photo with the join taken back. `before`: as the page knew it then. */
export const withoutJoin = (photo: Photo, removed: Photo, before: Photo): Photo => {
  const { rescanOf, ...rest } = photo;
  // After a reload nobody knows whether the mark was taken over from `removed`. Then it names that photo, so that the two stay a pair.
  const mark = !before.mergedIds?.includes(removed.id) ? before.rescanOf : rescanOf && rescanOf === removed.rescanOf ? removed.id : rescanOf;
  return { ...rest, mergedIds: (photo.mergedIds || []).filter(id => id !== removed.id), ...(mark ? { rescanOf: mark } : {}) };
};

/** Whether the kept value says everything that the removed one does. */
const holdsValue = (kept: Photo, removed: Photo, field: TextField): boolean => {
  if (field === 'dateOfPhoto') return isMorePrecise(plain(kept[field]), plain(removed[field]));
  const parts = (value?: string) => `,${plain(value).split(',').map(part => part.trim()).join()},`;
  return field === 'location' ? parts(kept[field]).includes(parts(removed[field])) : hasText(kept[field], removed[field]);
};
/** What joining puts together without a question. */
const JOINED_FIELDS = ['people', 'personIds', 'taggedAt', 'tags', 'faceTags', 'rejectedFaces', 'unconfirmed', 'uploadDate', 'separateFrom', 'notInSeries', 'notWith', 'notFromSeries'] as const;
/**
 * Whether a photo that was joined into `kept` has something that `kept` does not: joining once more would change it. Then it was
 * changed after the join was interrupted, or the owner chose the kept value. Nobody can tell which, so it has to be asked again.
 */
export const missesDetails = (kept: Photo, removed: Photo, match: ScanMatch | null): boolean => {
  const mergedIds = kept.mergedIds || [], joined = joinPhotos({ ...kept, mergedIds: mergedIds.filter(id => id !== removed.id) }, removed, match, { fields: {}, faces: {} }, []);
  return TEXT_FIELDS.some(field => { const rule = decide(kept, removed, field); return rule === 'removed' || rule === 'ask' && !holdsValue(kept, removed, field); })
    || decide(kept, removed, 'series') !== 'kept' || !sameValue(joined.series, kept.series) || joined.mergedIds!.some(id => !mergedIds.includes(id))
    || Object.keys(joined.aiMetadata || {}).some(field => !kept.aiMetadata?.[field as keyof typeof kept.aiMetadata])
    || JOINED_FIELDS.some(field => !sameValue(filled(joined[field]), filled(kept[field])));
};
