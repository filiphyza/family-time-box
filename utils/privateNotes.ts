import type { Photo } from '../types';

/**
 * The internal notes are for editors only, and a rule can refuse a record but not one field of it. In the cloud they
 * therefore live in records of their own, under the id of the photo or document. Records from before that still carry
 * them; they are moved by scripts/move-notes.mjs, or when they are changed.
 */
export const PHOTO_NOTES = 'photoNotes';
export const DOCUMENT_NOTES = 'documentNotes';
/** What the files of a photo's scans say, for the same reason. Not in the record of the notes, as an older page replaces that one whole. */
export const PHOTO_FILES = 'photoFiles';

/** A photo or document with its notes. Without a record of their own, it keeps the ones it still carries. */
export const withNotes = <T extends object>(record: T, stored: { notes?: unknown } | undefined): T =>
  typeof stored?.notes === 'string' ? { ...record, notes: stored.notes } : record;
/** A photo with its file details. */
export const withFiles = <T extends object>(record: T, stored: { scans?: unknown } | undefined): T =>
  stored?.scans ? { ...record, fileDetails: stored.scans as Photo['fileDetails'] } : record;
