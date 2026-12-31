import { FieldPath, FieldValue, type DocumentReference, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { ArchiveDocument, FamilyTreeData, FamilyTreeSuggestions } from '../../../types';
import { memberId, parseMember, permissionsOf, viewedFrom, type Role } from '../../../utils/roles';
import { emptyTreeSuggestions, validateTreeSuggestions } from '../../../utils/treeSuggestions';
import { detailsUnreadable, loadImageReference, nested, PhotoGone, splitPatch, toArchivePhoto, toFamilyTree, withoutDetails, type ArchivePhoto, type ArchiveSource, type FieldPatch, type FieldValues, type SuggestionWriter } from '../archive';
import { toArchiveDocument } from '../documents';
import { PHOTO_FIELDS, PHOTO_INDEX_FIELDS, signedBy } from '../firestoreSource';
import { PHOTO_INDEX_COLLECTION, withIndexes } from '../../../utils/photoIndexes';
import { DOCUMENT_NOTES, PHOTO_FILES, PHOTO_NOTES, withFiles, withNotes } from '../../../utils/privateNotes';

/** Audit trail of every change the hosted connector makes: who, what, and the record as it was. */
export const BACKUP_COLLECTION = 'mcpBackups';

// Firestore rejects undefined; the trail keeps deletions visible as null.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item) => item === undefined ? null : item));

/** Without what is undefined inside, as the app and the local connector store it. */
const stored = (value: unknown) => JSON.parse(JSON.stringify(value));

const toUpdate = (patch: FieldPatch) =>
  Object.fromEntries(Object.entries(patch).map(([field, value]) => [field, value === undefined ? FieldValue.delete() : value]));

/**
 * The archive as the hosted endpoint sees it. The Admin SDK skips the security rules, so the
 * endpoint checks the member record itself before anything here runs (see oauth.ts), and a relative
 * gets neither a writer nor the family's internal notes and file details. Writes are
 * transactions: Firestore re-runs the plan if the record changed meanwhile, so a suggestion is
 * always checked against the record it is written to.
 */
export class AdminSource implements ArchiveSource {
  readonly writer?: SuggestionWriter;
  readonly refusal?: string;
  private readonly edits: boolean;
  constructor(private readonly db: Firestore, private readonly actor: string, role: Role) {
    this.edits = permissionsOf(role).edit;
    if (this.edits) this.writer = this.createWriter();
    else this.refusal = 'This person can look at the archive but not change it. They propose corrections with “Suggest a correction” in the app, next to the photo, document or person.';
  }

  get description() { return `hosted archive (signed in as ${this.actor})`; }

  /** Notes or file details, by the id of the photo or document. For a relative they are not even read. */
  private async loadPrivate(collection: string) {
    return new Map(this.edits ? (await this.db.collection(collection).get()).docs.map(doc => [doc.id, doc.data()]) : []);
  }

  async loadPhotos(): Promise<ArchivePhoto[]> {
    const [snapshot, indexes, notes, files] = await Promise.all([
      this.db.collection('photos').select(...PHOTO_FIELDS.filter(field => this.edits || field !== 'notes')).get(),
      this.db.collection(PHOTO_INDEX_COLLECTION).select(...PHOTO_INDEX_FIELDS).get(), this.loadPrivate(PHOTO_NOTES),
      this.loadPrivate(PHOTO_FILES).catch(withoutDetails),
    ]);
    const byId = new Map(indexes.docs.map(doc => [doc.id, doc.data()]));
    return snapshot.docs.map(doc => toArchivePhoto({ ...withFiles(withNotes(withIndexes({ id: doc.id, ...doc.data() }, byId.get(doc.id)), notes.get(doc.id)), files?.get(doc.id)), ...(files ? {} : { detailsUnread: true }) }));
  }

  async loadDocuments(): Promise<ArchiveDocument[]> {
    const [documents, notes] = await Promise.all([this.db.collection('documents').get(), this.loadPrivate(DOCUMENT_NOTES)]);
    return documents.docs.map(doc => toArchiveDocument(withNotes({ id: doc.id, ...doc.data(), ...(this.edits ? {} : { notes: undefined }) }, notes.get(doc.id))));
  }

  async loadFamilyTree(): Promise<FamilyTreeData> {
    const id = memberId(this.actor);
    const [tree, member] = await Promise.all([this.db.doc('archive/familyTree').get(), this.db.doc(`members/${id}`).get()]);
    return viewedFrom(toFamilyTree(tree.exists ? tree.data() : undefined), parseMember(id, member.exists ? member.data() : undefined)?.personId);
  }

  // Storage download URLs carry their own access token, and only come from these records.
  loadImage(reference: string) { return loadImageReference(reference); }

  private backup(target: string, fields: string[], before: unknown, after: FieldPatch) {
    return { at: FieldValue.serverTimestamp(), by: this.actor, target, fields, before: plain(before), after: plain(after) };
  }

  /** The notes go to their own record, and out of the main one if it still carries some. */
  private write(tx: Transaction, ref: DocumentReference, notesRef: DocumentReference, patch: FieldPatch) {
    const signature = signedBy(this.actor), moves = 'notes' in patch;
    tx.update(ref, { ...toUpdate(moves ? { ...patch, notes: undefined } : patch), ...signature });
    if (moves) tx.set(notesRef, { notes: patch.notes ?? '', ...signature });
  }

  /** Only these fields: what others wrote about the same photo stays. */
  private writeDetails(tx: Transaction, ref: DocumentReference, exists: boolean, details: FieldValues) {
    const signature = signedBy(this.actor);
    if (!exists) { tx.create(ref, { scans: {}, ...stored(nested(details)), ...signature }); return; }
    // Not `set` with `mergeFields`: the SDK splits a scan id at its dots there, and refuses the write.
    const [[path, value], ...rest] = [...details, ...Object.entries(signature).map(([field, by]): FieldValues[number] => [[field], by])]
      .map(([path, value]) => [new FieldPath(...path), value === undefined ? FieldValue.delete() : stored(value)] as const);
    tx.update(ref, path, value, ...rest.flat());
  }

  private readonly createWriter = (): SuggestionWriter => ({
    updatePhoto: (id, plan) => this.db.runTransaction(async tx => {
      const ref = this.db.collection('photos').doc(id), notesRef = this.db.collection(PHOTO_NOTES).doc(id), filesRef = this.db.collection(PHOTO_FILES).doc(id);
      const [doc, index, notes, files] = await Promise.all([tx.get(ref), tx.get(this.db.collection(PHOTO_INDEX_COLLECTION).doc(id)), tx.get(notesRef), tx.get(filesRef).catch(detailsUnreadable)]);
      if (!doc.exists) throw new PhotoGone(id);
      const photo = toArchivePhoto(withFiles(withNotes(withIndexes({ id, ...doc.data() }, index.exists ? index.data() : undefined), notes.data()), files.data()));
      const patch = plan(photo);
      if (!patch) return { before: photo, patch };
      const { photo: own, details } = splitPatch(patch);
      const { detectedFaces, detectedFaceCount, ...before } = photo;
      if (Object.keys(own).length) this.write(tx, ref, notesRef, own);
      if (details.length) this.writeDetails(tx, filesRef, files.exists, details);
      tx.create(this.db.collection(BACKUP_COLLECTION).doc(), this.backup(`photos/${id}`, Object.keys(patch), before, patch));
      return { before: photo, patch };
    }, { maxAttempts: 3 }), // as the local connector

    updateDocument: (id, plan) => this.db.runTransaction(async tx => {
      const ref = this.db.collection('documents').doc(id), notesRef = this.db.collection(DOCUMENT_NOTES).doc(id);
      const [doc, notes] = await Promise.all([tx.get(ref), tx.get(notesRef)]);
      if (!doc.exists) throw new Error(`No document with id "${id}".`);
      const before = toArchiveDocument(withNotes({ id, ...doc.data() }, notes.data()));
      const patch = plan(before);
      this.write(tx, ref, notesRef, patch);
      tx.create(this.db.collection(BACKUP_COLLECTION).doc(), this.backup(`documents/${id}`, Object.keys(patch), before, patch));
    }),

    loadTreeSuggestions: async () => {
      const doc = await this.db.doc('archive/treeSuggestions').get();
      return doc.exists ? validateTreeSuggestions(doc.data()) : emptyTreeSuggestions();
    },

    updateTreeSuggestions: plan => this.db.runTransaction(async tx => {
      const ref = this.db.doc('archive/treeSuggestions');
      const doc = await tx.get(ref);
      const current: FamilyTreeSuggestions = doc.exists ? validateTreeSuggestions(doc.data()) : emptyTreeSuggestions();
      const next = validateTreeSuggestions(plan(current));
      tx.set(ref, { ...plain(next), ...signedBy(this.actor) });
      tx.create(this.db.collection(BACKUP_COLLECTION).doc(), this.backup('archive/treeSuggestions', ['suggestions'], current, { suggestions: next.suggestions }));
      return next;
    }),
  });
}
