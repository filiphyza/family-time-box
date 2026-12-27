/**
 * The internal notes are for editors only, and a rule can refuse a record but not one field of it. In the cloud they
 * therefore live in records of their own, under the id of the photo or document. Records from before that still carry
 * them; they are moved by scripts/move-notes.mjs, or when they are changed.
 */
export const PHOTO_NOTES = 'photoNotes';
export const DOCUMENT_NOTES = 'documentNotes';

/** A photo or document with its notes. Without a record of their own, it keeps the ones it still carries. */
export const withNotes = <T extends object>(record: T, stored: { notes?: unknown } | undefined): T =>
  typeof stored?.notes === 'string' ? { ...record, notes: stored.notes } : record;
