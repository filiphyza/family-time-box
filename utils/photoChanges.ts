import type { Photo } from '../types';

/**
 * One difference between two versions of a photo record. Saves write only these, so an edit made
 * from an outdated copy never undoes what someone else saved in the meantime.
 */
export type PhotoChange =
  /** `value` undefined removes the field. */
  | { path: string[]; value: unknown }
  /** Items of a list that came and went; other people's additions to the same list survive. */
  | { path: string[]; added: unknown[]; removed: unknown[] };

const MAP_FIELDS = new Set<string>(['aiMetadata', 'autoSuggestions', 'unconfirmed', 'taggedAt', 'notFromSeries']);
const LIST_FIELDS = new Set<string>(['people', 'personIds', 'tags', 'faceTags', 'rejectedFaces', 'separateFrom', 'mergedIds', 'notInSeries', 'notWith']);
const AI_FIELDS = ['dateOfPhoto', 'location', 'description'] as const;

// Firestore does not keep the order of keys, so {a, b} and {b, a} are the same value.
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);

export const sameValue = (a: unknown, b: unknown): boolean => a === b ||
  (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && canonical(a) === canonical(b));

const listChange = (path: string[], before: unknown[], after: unknown[]): PhotoChange => {
  const beforeKeys = new Set(before.map(canonical));
  const afterKeys = new Set(after.map(canonical));
  const added = after.filter(item => !beforeKeys.has(canonical(item)));
  const removed = before.filter(item => !afterKeys.has(canonical(item)));
  // A list with repeated items, or one that was only reordered, cannot be described item by item.
  if (beforeKeys.size !== before.length || afterKeys.size !== after.length || (!added.length && !removed.length)) return { path, value: after };
  return { path, added, removed };
};

export class PhotoChangedElsewhere extends Error {}

/** What turns `before` into `after`. */
export function photoChanges(before: Photo, after: Photo): PhotoChange[] {
  const changes: PhotoChange[] = [];
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = (before as any)[field], next = (after as any)[field];
    if (sameValue(old, next)) continue;
    if (field === 'fileDetails') {
      for (const scan of new Set([...Object.keys(old || {}), ...Object.keys(next || {})])) {
        const was = old?.[scan], is = next?.[scan];
        if (!is) changes.push({ path: [field, scan], value: undefined });
        else for (const key of new Set([...Object.keys(was || {}), ...Object.keys(is)])) if (!sameValue(was?.[key], is[key])) changes.push({ path: [field, scan, key], value: is[key] });
      }
    } else if (MAP_FIELDS.has(field)) {
      for (const key of new Set([...Object.keys(old || {}), ...Object.keys(next || {})])) {
        if (!sameValue(old?.[key], next?.[key])) changes.push({ path: [field, key], value: next?.[key] });
      }
    } else if (LIST_FIELDS.has(field) && Array.isArray(old ?? []) && Array.isArray(next)) changes.push(listChange([field], old ?? [], next)); // two people may each start the same list
    else changes.push({ path: [field], value: next });
  }
  // A newly entered value is no longer the AI's, even if a suggestion for it arrived unseen.
  for (const field of AI_FIELDS) {
    if (!sameValue(before[field], after[field]) && !after.aiMetadata?.[field] && !changes.some(({ path }) => path[0] === 'aiMetadata' && path[1] === field)) {
      changes.push({ path: ['aiMetadata', field], value: undefined });
    }
  }
  // Nor does it get the mark of such a suggestion.
  for (const [field, mark] of [['dateOfPhoto', 'date'], ['location', 'location']] as const) {
    if (!sameValue(before[field], after[field]) && !after.unconfirmed?.[mark] && !changes.some(({ path }) => path[0] === 'unconfirmed' && path[1] === mark)) changes.push({ path: ['unconfirmed', mark], value: undefined });
  }
  return changes;
}

/** The record with this value at the path, or without the field when there is none. */
const withValue = (record: Record<string, any> | undefined, [key, ...rest]: string[], value: unknown): Record<string, any> | undefined => {
  if (value === undefined && !(record && key in record)) return record;
  if (rest.length) return { ...record, [key]: withValue(record?.[key], rest, value) };
  const { [key]: _removed, ...others } = record || {};
  return value === undefined ? others : { ...record, [key]: value };
};

/** Applies changes to a possibly newer record. Applying the same changes twice changes nothing more. */
export function applyPhotoChanges(photo: Photo, changes: PhotoChange[]): Photo {
  let result: Record<string, any> = { ...photo };
  for (const change of changes) {
    if ('added' in change) {
      const [field] = change.path;
      const removed = new Set(change.removed.map(canonical));
      const kept = ((result[field] || []) as unknown[]).filter(item => !removed.has(canonical(item)));
      const present = new Set(kept.map(canonical));
      result[field] = [...kept, ...change.added.filter(item => !present.has(canonical(item)))];
    } else result = withValue(result, change.path, change.value)!;
  }
  return result as Photo;
}

/** `after` as edited by hand: values that were changed are the family's own, not suggestions any more. */
export function asManualEdit(before: Photo, after: Photo): Photo {
  const next = { ...after };
  const metadataChanged = before.dateOfPhoto !== after.dateOfPhoto || before.location !== after.location;
  const facesChanged = JSON.stringify(before.faceTags) !== JSON.stringify(after.faceTags) || JSON.stringify(before.people) !== JSON.stringify(after.people) || JSON.stringify(before.personIds) !== JSON.stringify(after.personIds);
  if (next.autoSuggestions && (metadataChanged || facesChanged)) next.autoSuggestions = { ...next.autoSuggestions,
    ...(metadataChanged ? { metadata: false } : {}), ...(facesChanged ? { faces: false, ...(next.autoSuggestions.file ? { file: false } : {}) } : {}) };
  for (const field of AI_FIELDS) if (before[field] !== after[field] && next.aiMetadata?.[field]) {
    next.aiMetadata = { ...next.aiMetadata };
    delete next.aiMetadata[field];
  }
  return next;
}

/** `latest`, plus whatever `mine` changed since `base`. */
export const rebasePhoto = (latest: Photo, base: Photo, mine: Photo): Photo => applyPhotoChanges(latest, photoChanges(base, mine));

/** `latest`, reusing the objects of `known` for everything that did not change; `known` itself when nothing did. */
export function adoptPhoto(known: Photo, latest: Photo): Photo {
  const result: Record<string, any> = {};
  let changed = false;
  for (const field of new Set([...Object.keys(known), ...Object.keys(latest)])) {
    const old = (known as any)[field], next = (latest as any)[field];
    const same = sameValue(old, next);
    if (!same) changed = true;
    if (next !== undefined) result[field] = same ? old : next;
  }
  return changed ? result as Photo : known;
}
