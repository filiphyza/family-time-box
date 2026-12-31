import type { FileDetails, Photo } from '../types';
import { hasScan, shownScanId } from './fileSource';
import { sameValue } from './photoChanges';

// File details that go to another name or photo together with their scan. scanStorage.ts says when.

type Files = NonNullable<Photo['fileDetails']>;
/** Marks say something about other fields, so they go where the values of those come from. */
const MARKS: Record<string, string[]> = { byClaude: ['title', 'comment'], printSizeCalculated: ['printSize'], commentSource: ['comment'] };

/**
 * What the target says after a scan's details went there from the source. `base` is what was copied before: whoever changed a field
 * since has the say. `conflict`: the source says something about a field that the target says differently, and nobody knows who is right.
 */
export const mergeDetails = (base?: FileDetails, source?: FileDetails, target?: FileDetails): { details: FileDetails; conflict: boolean } => {
  const [before, theirs, own] = [base, source, target].map(side => side ?? {}) as Record<string, unknown>[], details: Record<string, unknown> = {};
  let conflict = false;
  const decide = (field: string) => {
    if (sameValue(theirs[field], own[field]) || sameValue(theirs[field], before[field])) return own[field];
    if (sameValue(own[field], before[field])) return theirs[field];
    if (theirs[field] !== undefined) conflict = true;
    return own[field];
  };
  const put = (field: string, value: unknown) => { if (value !== undefined) details[field] = value; };
  const fields = [...new Set([before, theirs, own].flatMap(Object.keys))];
  for (const field of fields) if (!MARKS[field]) put(field, decide(field));
  for (const [field, about] of Object.entries(MARKS)) if (fields.includes(field)) {
    const [asTheirs, asOwn] = [theirs, own].map(side => about.every(name => sameValue(details[name], side[name])));
    // The own mark also stays when the source only adds a field to what it is about.
    const ownStays = own[field] !== undefined && !sameValue(own[field], before[field]) && about.every(name => own[name] === undefined || sameValue(details[name], own[name]));
    put(field, asTheirs && asOwn ? decide(field) : asTheirs && !ownStays ? theirs[field] : own[field]);
    // A mark that is about a value of the source, but would not be there any more.
    if (theirs[field] !== undefined && !sameValue(details[field], theirs[field]) && (!asOwn || !sameValue(theirs[field], before[field]))
      && about.some(name => theirs[name] !== undefined && sameValue(details[name], theirs[name]))) conflict = true;
    if (field !== 'byClaude' || !details[field] || [theirs, own].some(side => [field, ...about].every(name => sameValue(side[name], before[name])))) continue;
    // Both sides have a say, and what one of them entered by hand must not look like Claude's.
    const byHand = (side: Record<string, unknown>) => side[field] === undefined && about.some(name => side[name] !== undefined && sameValue(details[name], side[name]));
    if (byHand(own)) { delete details[field]; conflict = true; }
    // A text by hand is shown rather than the mark. Where both say the same, the own mark stays.
    else if (byHand(theirs)) { if (about.some(name => !sameValue(details[name], own[name]))) delete details[field]; else conflict = true; }
  }
  return { details: details as FileDetails, conflict };
};

const orNone = (details: FileDetails | undefined) => details && Object.keys(details).length ? details : undefined;
/** The photo with these entries; an empty one goes. */
export const withEntries = (photo: Photo, entries: Record<string, FileDetails | undefined>): Photo => {
  const files: Files = { ...photo.fileDetails };
  for (const [name, details] of Object.entries(entries)) if (orNone(details)) files[name] = details!; else delete files[name];
  return sameValue(files, photo.fileDetails ?? {}) ? photo : { ...photo, fileDetails: files };
};
export const withoutEntries = (photo: Photo, gone: (name: string) => boolean): Photo => withEntries(photo, Object.fromEntries(Object.keys(photo.fileDetails ?? {}).filter(gone).map(name => [name, undefined])));

// Besides its scans, a photo can have two kinds of entries about one of them. Both begin with its name and "~", and nobody sees them.
/** What the photo `fromId` said about a scan: it is not lost with that photo. */
const secondName = (name: string, fromId: string) => `${name}~${fromId}`;
/** The place for that: it never replaces something else that was kept before. */
const placeOf = (photo: Photo, name: string, fromId: string, details: FileDetails | undefined): string => {
  const there = photo.fileDetails?.[name];
  return !there || sameValue(there, details) ? name : placeOf(photo, secondName(name, fromId), fromId, details);
};
const withKept = (photo: Photo, fromId: string, entries: (readonly [string, FileDetails | undefined])[]): Photo =>
  entries.reduce((next, [name, details]) => withEntries(next, { [placeOf(next, name, fromId, details)]: details }), photo);
/**
 * What was copied between this scan and one of another photo, until everything is done: the `base` of mergeDetails for a later try.
 * Both photos have it, and it counts only while both do: an entry that is replaced or renamed loses it, on whichever side that is.
 */
export const baseName = (name: string, otherId: string, otherName: string) => `${name}~${otherId}~${otherName}~base`;
export const isBase = (name: string) => name.endsWith('~base');
export const isBaseFrom = (fromId: string) => (name: string) => isBase(name) && name.split('~')[1] === fromId;
export const isAbout = (scanId: string) => (name: string) => name === scanId || name.startsWith(`${scanId}~`);
const isBaseOf = (scanId: string) => (name: string) => isBase(name) && isAbout(scanId)(name);
const scanOf = (name: string) => name.split('~')[0];

/** `photo` with what `source` says about its scan `name`. While its record does not name that scan, an entry there is only left over from before; what is nowhere else in it is kept. */
export const takeDetails = (photo: Photo, name: string, fromId: string, source: FileDetails | undefined, base: FileDetails | undefined): Photo => {
  if (!hasScan(photo, name)) {
    const left = photo.fileDetails?.[name];
    const copied = sameValue(left, source) || Object.entries(photo.fileDetails ?? {}).some(([other, details]) => isBaseOf(name)(other) && sameValue(left, details));
    return withKept(withEntries(withoutEntries(photo, isBaseOf(name)), { [name]: source }), photo.id, copied ? [] : [[secondName(name, photo.id), left]]);
  }
  const { details, conflict } = mergeDetails(base, source, photo.fileDetails?.[name]);
  return withKept(withEntries(photo, { [name]: details }), fromId, conflict ? [[secondName(name, fromId), source]] : []);
};
const knownBase = (photo: Photo, name: string, from: Photo, scanId: string) => {
  const base = photo.fileDetails?.[baseName(name, from.id, scanId)];
  return sameValue(base, from.fileDetails?.[baseName(scanId, photo.id, name)]) ? base : undefined;
};
/** The same from a scan of another photo. Returns both photos, as both know then what was copied. */
export const copyDetails = (photo: Photo, name: string, from: Photo, scanId: string): [Photo, Photo] => {
  const source = from.fileDetails?.[scanId];
  return [withEntries(takeDetails(photo, name, from.id, source, knownBase(photo, name, from, scanId)), { [baseName(name, from.id, scanId)]: source }),
    withEntries(from, { [baseName(scanId, photo.id, name)]: source })];
};

const secondsOf = (photo: Photo, scanId: string) => Object.entries(photo.fileDetails ?? {}).filter(([name]) => name !== scanId && isAbout(scanId)(name) && !isBase(name));
const renamedSeconds = (photo: Photo, scanId: string, name: string) => secondsOf(photo, scanId).map(([second, details]) => [name + second.slice(scanId.length), details] as const);
/** Before a turn is in the record: everything about the scan is under its new name, too. */
export const startRename = (photo: Photo, scanId: string, name: string): Photo => withEntries(photo, { ...Object.fromEntries(renamedSeconds(photo, scanId, name)), [name]: photo.fileDetails?.[scanId] });
/** After a turn: everything about the scan goes to its new name. `copied`: what went there already. */
export const renameDetails = (photo: Photo, scanId: string, name: string, copied: FileDetails | undefined): Photo => {
  const source = photo.fileDetails?.[scanId], seconds = renamedSeconds(photo, scanId, name);
  // Without a source it is done already, and only the answer was lost.
  return withKept(withoutEntries(source ? takeDetails(photo, name, photo.id, source, copied) : photo, isAbout(scanId)), photo.id, seconds);
};
/** With `text` on a line of its own, unless it is there already. */
export const addText = (present: string | undefined, text: string): string =>
  !present?.trim() || text.startsWith(`${present}\n`) ? text : `\n${present}\n`.includes(`\n${text}\n`) ? present : `${present}\n${text}`;
/**
 * Before and after a scan is deleted: the text on the back and a print size that somebody gave are about the print, so the shown scan
 * gets them, also what another photo said. Only a calculated size gives way. `copied`: the details as they went over before; what is the same since is not added again.
 */
export const keepPrint = (photo: Photo, scanId: string, copied?: Files): Photo => {
  const shown = shownScanId(photo);
  if (shown === scanId) return photo;
  const own = { ...photo.fileDetails?.[shown] };
  for (const [name, details] of [[scanId, photo.fileDetails?.[scanId]] as const, ...secondsOf(photo, scanId)]) {
    const { back, printSize, printSizeCalculated } = details ?? {}, before = copied?.[name];
    if (back?.trim() && back !== before?.back) own.back = addText(own.back, back);
    if (!printSize || printSizeCalculated || printSize === before?.printSize && !before.printSizeCalculated || own.printSize && !own.printSizeCalculated) continue;
    own.printSize = printSize;
    delete own.printSizeCalculated;
  }
  return withEntries(photo, { [shown]: own });
};
/** Before a scan gets a photo of its own, which will have the id `newId`. Returns `from`, and the details for that photo. */
export const startSeparate = (from: Photo, scanId: string, newId: string): [Photo, Files | undefined] => {
  const source = orNone(from.fileDetails?.[scanId]), files: Files = { ...Object.fromEntries(secondsOf(from, scanId)), ...(source ? { [scanId]: source, [baseName(scanId, from.id, scanId)]: source } : {}) };
  return [withEntries(from, { [baseName(scanId, newId, scanId)]: source }), Object.keys(files).length ? files : undefined];
};
/** The same when an earlier try made that photo already. Returns both. */
export const copyToSeparate = (own: Photo, from: Photo, scanId: string): [Photo, Photo] => {
  const [taken, left] = copyDetails(own, scanId, from, scanId);
  return [withKept(taken, from.id, secondsOf(from, scanId)), left];
};
/** After a separation: everything about the scan goes to its own photo. Returns `own` and what is left of `from`. */
export const moveDetails = (own: Photo, from: Photo, scanId: string): [Photo, Photo] => {
  const source = from.fileDetails?.[scanId], taken = source ? takeDetails(own, scanId, from.id, source, knownBase(own, scanId, from, scanId)) : own;
  return [withEntries(withKept(taken, from.id, secondsOf(from, scanId)), { [baseName(scanId, from.id, scanId)]: undefined }), withoutEntries(from, isAbout(scanId))];
};

/** Entries that are not about a scan which `from` still has, and second ones, under the names they get in another photo. */
const leftOver = (from: Photo, names: Map<string, string>) => Object.entries(from.fileDetails ?? {}).filter(([name]) => !names.has(name) && !isBase(name))
  .map(([name, details]) => [secondName((names.get(scanOf(name)) ?? scanOf(name)) + name.slice(scanOf(name).length), from.id), details] as const);
/** `names`: of the scans of `from` in `photo`. Returns both photos, see copyDetails. */
export const copyAllDetails = (photo: Photo, from: Photo, names: Map<string, string>): [Photo, Photo] => {
  const [kept, other] = [...names].reduce<[Photo, Photo]>(([to, source], [scanId, name]) => copyDetails(to, name, source, scanId), [photo, from]);
  return [withKept(kept, from.id, leftOver(from, names)), other];
};
/** Whether `from` says just what was copied. */
export const isCopied = (photo: Photo, from: Photo, names: Map<string, string>): boolean =>
  [...names].every(([scanId, name]) => sameValue(orNone(photo.fileDetails?.[baseName(name, from.id, scanId)]), orNone(from.fileDetails?.[scanId])))
  && leftOver(from, names).every(([name, details]) => !orNone(details) || photo.fileDetails?.[placeOf(photo, name, from.id, details)] !== undefined);
