import type { FileDetails, Photo } from '../types';
import { hasScan } from './fileSource';
import { sameValue } from './photoChanges';

// File details that go to another name or photo together with their scan. scanStorage.ts says when.

type Files = NonNullable<Photo['fileDetails']>;
/** Marks say something about other fields, so they go where the values of those come from. */
const MARKS: Partial<Record<string, string[]>> = { printSizeCalculated: ['printSize'], commentSource: ['comment'], byClaude: ['title', 'comment'] };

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
  for (const field of fields) if (MARKS[field]) {
    const [asTheirs, asOwn] = [theirs, own].map(side => MARKS[field]!.every(name => sameValue(details[name], side[name])));
    put(field, asTheirs && asOwn ? decide(field) : asTheirs ? theirs[field] : asOwn || sameValue(theirs[field], own[field]) ? own[field] : undefined);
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

/** The second entry of a scan: what the photo `fromId` said about it. Nobody sees it, but it is not lost with that photo. */
const secondName = (name: string, fromId: string) => `${name}~${fromId}`;
/** Until everything is done, what was copied stays beside it, also for a later try: the `base` of mergeDetails. */
export const baseName = (scanId: string, fromId: string) => `${secondName(scanId, fromId)}~base`;
const isBase = (name: string) => name.endsWith('~base');
export const isBaseFrom = (fromId: string) => (name: string) => name.endsWith(`~${fromId}~base`);
export const isAbout = (scanId: string) => (name: string) => name === scanId || name.startsWith(`${scanId}~`);

/** `photo` with what `source` says about its scan `name`. While its record does not name that scan, an entry there is only left over from before. */
export const takeDetails = (photo: Photo, name: string, fromId: string, source: FileDetails | undefined, base: FileDetails | undefined): Photo => {
  if (!hasScan(photo, name)) return withEntries(photo, { [name]: source });
  const { details, conflict } = mergeDetails(base, source, photo.fileDetails?.[name]);
  return withEntries(photo, { [name]: details, ...(conflict ? { [secondName(name, fromId)]: source } : {}) });
};
/** The same, and keeps what was copied. */
export const copyDetails = (photo: Photo, name: string, from: Photo, scanId: string): Photo => {
  const source = from.fileDetails?.[scanId], base = baseName(scanId, from.id);
  return withEntries(takeDetails(photo, name, from.id, source, photo.fileDetails?.[base]), { [base]: source });
};

/** Entries of scans that `from` does not have any more, under the names they get in another photo. */
const leftOver = (from: Photo, names: Map<string, string>) => Object.entries(from.fileDetails ?? {}).filter(([scanId]) => !names.has(scanId) && !isBase(scanId)).map(([scanId, details]) => [secondName(scanId, from.id), details] as const);
/** `names`: of the scans of `from` in `photo`. */
export const copyAllDetails = (photo: Photo, from: Photo, names: Map<string, string>): Photo =>
  withEntries([...names].reduce((next, [scanId, name]) => copyDetails(next, name, from, scanId), photo), Object.fromEntries(leftOver(from, names)));
/** Whether `from` says just what was copied. */
export const isCopied = (photo: Photo, from: Photo, names: Map<string, string>): boolean =>
  [...[...names.keys()].map(scanId => [baseName(scanId, from.id), from.fileDetails?.[scanId]] as const), ...leftOver(from, names)]
    .every(([name, details]) => sameValue(orNone(photo.fileDetails?.[name]), orNone(details)));
