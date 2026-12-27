import type { ArchiveDocument, FamilyTreeData, FamilyTreeSuggestions } from '../../types';
import { emptyTreeSuggestions, validateTreeSuggestions } from '../../utils/treeSuggestions';
import { memberId, parseMember, viewedFrom } from '../../utils/roles';
import { appendBackup, type BackupEntry } from './backups';
import { loadImageReference, toArchivePhoto, toFamilyTree, type ArchivePhoto, type ArchiveSource, type FieldPatch, type ArchiveUploader, type SuggestionWriter } from './archive';
import { toArchiveDocument } from './documents';
import { writeCredentials, type StoredCredentials } from './credentials';
import { PHOTO_INDEX_COLLECTION, withIndexes } from '../../utils/photoIndexes';
import { DOCUMENT_NOTES, PHOTO_NOTES, withNotes } from '../../utils/privateNotes';

/**
 * Reads the hosted archive through the Firestore REST API with the user's own Firebase ID token,
 * so firestore.rules (who has access, and in what role) decide what the connector may see, exactly as in the
 * app. Every change says who made it (signedBy).
 */

type FirestoreValue = Record<string, any>;

export const decodeFirestoreValue = (value: FirestoreValue | undefined): unknown => {
  if (!value) return undefined;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('referenceValue' in value) return value.referenceValue;
  if ('bytesValue' in value) return value.bytesValue;
  if ('geoPointValue' in value) return value.geoPointValue;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeFirestoreValue);
  if ('mapValue' in value) return decodeFirestoreFields(value.mapValue.fields);
  return undefined;
};

/** JS → Firestore value, as the web SDK stores it (whole numbers as integers). Undefined keys are left out. */
export const encodeFirestoreValue = (value: unknown): FirestoreValue => {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeFirestoreValue) } };
  if (typeof value === 'object') return { mapValue: { fields: encodeFirestoreFields(value as Record<string, unknown>) } };
  throw new Error(`Cannot store a ${typeof value} in Firestore.`);
};

export const encodeFirestoreFields = (value: Record<string, unknown>): Record<string, FirestoreValue> =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, encodeFirestoreValue(item)]));

/** A patch with dotted paths → the nested document body; deleted paths stay only in the update mask. */
export const patchBody = (patch: FieldPatch): Record<string, unknown> => {
  const body: Record<string, any> = {};
  for (const [fieldPath, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const parts = fieldPath.split('.');
    let target = body;
    for (const part of parts.slice(0, -1)) target = target[part] ??= {};
    target[parts[parts.length - 1]] = value;
  }
  return body;
};

export const decodeFirestoreFields = (fields: Record<string, FirestoreValue> | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeFirestoreValue(value)]));

/**
 * Top-level photo fields to fetch; leaves out the scene fingerprint, the largest field. Face
 * detections come from the photo's index record (photoIndexes), or from the photo record itself
 * while it is not yet migrated.
 */
export const PHOTO_FIELDS = [
  'id', 'fileName', 'uploadDate', 'description', 'notes', 'unconfirmed', 'location', 'people', 'personIds', 'tags', 'faceTags', 'dateOfPhoto',
  'originalUrl', 'originalRevision', 'restoredUrl', 'thumbnailUrl', 'thumbnailSource', 'aiMetadata',
  'autoSuggestions', 'faceRecognition',
];
/** From an index record only the face detections are needed. */
export const PHOTO_INDEX_FIELDS = ['faceRecognition'];

/** Says in a record who changed it; the rules refuse a change without it, and the change history shows it. */
export const signedBy = (email: string) => ({ changedBy: memberId(email), changedVia: 'claude' });

export class AuthError extends Error {}
class ConflictError extends Error {}
const WRITE_ATTEMPTS = 3;

export class IdTokenProvider {
  private cached?: { token: string; expiresAt: number };
  constructor(private credentials: StoredCredentials, private readonly persist = writeCredentials) {}

  get email() { return this.credentials.email; }

  private refreshing?: Promise<string>;

  async token(): Promise<string> {
    if (this.cached && Date.now() < this.cached.expiresAt - 60_000) return this.cached.token;
    // Parallel requests share one refresh (the refresh token may rotate).
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    const response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(this.credentials.firebaseConfig.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: this.credentials.referer },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.credentials.refreshToken }),
    });
    const body = await response.json().catch(() => ({})) as Record<string, any>;
    if (!response.ok) {
      const reason = body?.error?.message || `HTTP ${response.status}`;
      throw new AuthError(`The saved sign-in no longer works (${reason}). Run "npm run mcp:login" in the app folder to sign in again.`);
    }
    this.cached = { token: body.id_token, expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000 };
    if (body.refresh_token && body.refresh_token !== this.credentials.refreshToken) {
      this.credentials = { ...this.credentials, refreshToken: body.refresh_token };
      await this.persist(this.credentials).catch(() => undefined);
    }
    return this.cached.token;
  }
}

export class FirestoreSource implements ArchiveSource {
  private readonly base: string;
  constructor(private readonly credentials: StoredCredentials, private readonly tokens = new IdTokenProvider(credentials)) {
    this.base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(credentials.firebaseConfig.projectId)}/databases/(default)/documents`;
  }

  get description() { return `Firebase project ${this.credentials.firebaseConfig.projectId}, signed in as ${this.tokens.email}`; }

  private async request(url: string, init: RequestInit = {}): Promise<Record<string, any> | undefined> {
    const response = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> || {}), Authorization: `Bearer ${await this.tokens.token()}` } });
    if (response.status === 404 && !init.method) return undefined;
    const body = await response.json().catch(() => ({})) as Record<string, any>;
    if (response.status === 401 || response.status === 403) {
      throw new AuthError(`Firebase refused access for ${this.tokens.email}. It is not invited to the archive, or its role does not allow this (Settings › People in the app).`);
    }
    // The document changed after it was read (or was created meanwhile): read again and retry.
    if (init.method && (body?.error?.status === 'FAILED_PRECONDITION' || body?.error?.status === 'ALREADY_EXISTS' || response.status === 409 || response.status === 404)) {
      throw new ConflictError(body?.error?.message || 'The document changed.');
    }
    if (!response.ok) throw new Error(`Firestore request failed: ${body?.error?.message || `HTTP ${response.status}`}`);
    return body;
  }

  private get(url: string) { return this.request(url); }

  /** Several records at once or none, each on condition that it is as it was read (undefined: not there). */
  private async commit(writes: { path: string; fields: Record<string, unknown>; read?: { updateTime: string } }[]) {
    const signature = signedBy(this.tokens.email), root = new URL(this.base).pathname.replace('/v1/', '');
    await this.request(`${this.base}:commit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: writes.map(({ path, fields, read }) => ({
      update: { name: `${decodeURIComponent(root)}/${path}`, fields: encodeFirestoreFields({ ...patchBody(fields), ...signature }) },
      updateMask: { fieldPaths: [...Object.keys(fields), ...Object.keys(signature)] }, currentDocument: read ? { updateTime: read.updateTime } : { exists: false },
    })) }) });
  }

  /**
   * Read → plan → back up → PATCH only the planned fields, on condition the document is unchanged.
   * `notesPath`: where its internal notes are; `plan` gets them, and changed ones are saved there.
   */
  private async patchDocument<T>(path: string, mask: string[] | null, plan: (document: Record<string, any> | undefined) => { patch: FieldPatch; result: T; before: unknown }, mustExist: boolean, notesPath?: string): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const query = new URLSearchParams();
      mask?.forEach(field => query.append('mask.fieldPaths', field));
      const document = await this.get(`${this.base}/${path}${query.size ? `?${query}` : ''}`);
      if (!document && mustExist) throw new Error(`${path} does not exist.`);
      const notes = notesPath ? await this.get(`${this.base}/${notesPath}`) as { fields: Record<string, FirestoreValue>; updateTime: string } | undefined : undefined;
      const { patch, result, before } = plan(document && notes?.fields.notes ? { ...document, fields: { ...document.fields, notes: notes.fields.notes } } : document);
      const fields = Object.keys(patch);
      const write = new URLSearchParams();
      const signature = signedBy(this.tokens.email);
      [...fields, ...Object.keys(signature)].forEach(field => write.append('updateMask.fieldPaths', field));
      if (document) write.set('currentDocument.updateTime', document.updateTime);
      else write.set('currentDocument.exists', 'false');
      const entry: BackupEntry = { target: path, fields, before, after: patch };
      await appendBackup(entry);
      try {
        if (notesPath && 'notes' in patch) {
          await this.commit([{ path: decodeURIComponent(path), fields: { ...patch, notes: undefined }, read: document as { updateTime: string } }, { path: decodeURIComponent(notesPath), fields: { notes: patch.notes ?? '' }, read: notes }]);
          return result;
        }
        await this.request(`${this.base}/${path}?${write}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: encodeFirestoreFields({ ...patchBody(patch), ...signature }) }),
        });
        return result;
      } catch (error) {
        if (!(error instanceof ConflictError) || attempt >= WRITE_ATTEMPTS) throw error;
      }
    }
  }

  /** The face detections of one photo; undefined when it has no index record yet. */
  private async loadIndex(id: string): Promise<Record<string, unknown> | undefined> {
    const query = new URLSearchParams();
    PHOTO_INDEX_FIELDS.forEach(field => query.append('mask.fieldPaths', field));
    const document = await this.get(`${this.base}/${PHOTO_INDEX_COLLECTION}/${encodeURIComponent(id)}?${query}`);
    return document ? decodeFirestoreFields(document.fields) : undefined;
  }

  readonly writer: SuggestionWriter = {
    updatePhoto: async (id, plan) => {
      const index = await this.loadIndex(id);
      return this.patchDocument(`photos/${encodeURIComponent(id)}`, PHOTO_FIELDS, document => {
        const fields = decodeFirestoreFields(document!.fields);
        fields.id ||= id;
        const photo = toArchivePhoto(withIndexes(fields, index));
        const patch = plan(photo);
        const { detectedFaces, detectedFaceCount, ...before } = photo;
        return { patch, before, result: { before: photo, patch } };
      }, true, `${PHOTO_NOTES}/${encodeURIComponent(id)}`);
    },
    updateDocument: async (id, plan) => {
      if (!await this.get(`${this.base}/documents/${encodeURIComponent(id)}?mask.fieldPaths=id`)) throw new Error(`No document with id "${id}".`);
      return this.patchDocument(`documents/${encodeURIComponent(id)}`, null, document => {
        const before = toArchiveDocument({ id, ...decodeFirestoreFields(document!.fields) });
        return { patch: plan(before), before, result: undefined };
      }, true, `${DOCUMENT_NOTES}/${encodeURIComponent(id)}`);
    },
    loadTreeSuggestions: async () => {
      const document = await this.get(`${this.base}/archive/treeSuggestions`);
      return document ? validateTreeSuggestions(decodeFirestoreFields(document.fields)) : emptyTreeSuggestions();
    },
    updateTreeSuggestions: plan => this.patchDocument('archive/treeSuggestions', null, document => {
      const current = document ? validateTreeSuggestions(decodeFirestoreFields(document.fields)) : emptyTreeSuggestions();
      const next = validateTreeSuggestions(plan(current));
      return { patch: { suggestions: next.suggestions }, before: current, result: next };
    }, false),
  };

  /** Same objects and records as the app's upload (storageService.ts FirebaseStorageService.savePhoto). */
  readonly uploader: ArchiveUploader = {
    uploadImage: async (objectPath, bytes, contentType) => {
      const bucket = this.credentials.firebaseConfig.storageBucket;
      if (!bucket) throw new Error('The saved sign-in has no storage bucket. Run "npm run mcp:login" again.');
      const response = await fetch(`https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o?name=${encodeURIComponent(objectPath)}&uploadType=media`, {
        method: 'POST', headers: { Authorization: `Firebase ${await this.tokens.token()}`, 'Content-Type': contentType }, body: new Uint8Array(bytes),
      });
      const body = await response.json().catch(() => ({})) as Record<string, any>;
      if (response.status === 401 || response.status === 403) throw new AuthError(`Firebase Storage refused the upload for ${this.tokens.email}. Only the owner and editors can add images.`);
      if (!response.ok) throw new Error(`Image upload failed: ${body?.error?.message || `HTTP ${response.status}`}`);
      const token = String(body.downloadTokens || '').split(',')[0];
      if (!token) throw new Error('Firebase Storage returned no download token.');
      return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`;
    },
    createPhoto: record => this.createRecord('photos', PHOTO_NOTES, record),
    createDocument: record => this.createRecord('documents', DOCUMENT_NOTES, { ...record }),
  };

  private async createRecord(collection: string, notesCollection: string, record: Record<string, unknown>) {
    const id = String(record.id);
    await appendBackup({ target: `${collection}/${id}`, fields: Object.keys(record), before: null, after: record });
    if (record.notes) {
      const { notes, ...rest } = record;
      return this.commit([{ path: `${collection}/${id}`, fields: rest }, { path: `${notesCollection}/${id}`, fields: { notes } }]);
    }
    await this.request(`${this.base}/${collection}/${encodeURIComponent(id)}?currentDocument.exists=false`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: encodeFirestoreFields({ ...record, ...signedBy(this.tokens.email) }) }),
    });
  }

  /** Every document of a collection (only `fields`), by document id. */
  private async listCollection(collection: string, fields: string[]): Promise<Map<string, Record<string, unknown>>> {
    const documents = new Map<string, Record<string, unknown>>();
    let pageToken = '';
    do {
      const query = new URLSearchParams({ pageSize: '300' });
      fields.forEach(field => query.append('mask.fieldPaths', field));
      if (pageToken) query.set('pageToken', pageToken);
      const page = await this.get(`${this.base}/${collection}?${query}`);
      for (const document of page?.documents || []) documents.set(String(document.name).split('/').pop()!, decodeFirestoreFields(document.fields));
      pageToken = page?.nextPageToken || '';
    } while (pageToken);
    return documents;
  }

  async loadPhotos(): Promise<ArchivePhoto[]> {
    const [records, indexes, notes] = await Promise.all([
      this.listCollection('photos', PHOTO_FIELDS), this.listCollection(PHOTO_INDEX_COLLECTION, PHOTO_INDEX_FIELDS), this.listCollection(PHOTO_NOTES, ['notes']),
    ]);
    return [...records].map(([id, fields]) => {
      fields.id ||= id;
      return toArchivePhoto(withNotes(withIndexes(fields, indexes.get(id)), notes.get(id)));
    });
  }

  async loadDocuments(): Promise<ArchiveDocument[]> {
    const [records, notes] = await Promise.all([this.listCollection('documents', []), this.listCollection(DOCUMENT_NOTES, ['notes'])]);
    return [...records].map(([id, fields]) => toArchiveDocument(withNotes({ id, ...fields }, notes.get(id))));
  }

  async loadFamilyTree(): Promise<FamilyTreeData> {
    const id = memberId(this.tokens.email);
    const [tree, member] = await Promise.all([this.get(`${this.base}/archive/familyTree`), this.get(`${this.base}/members/${encodeURIComponent(id)}`)]);
    return viewedFrom(toFamilyTree(tree ? decodeFirestoreFields(tree.fields) : undefined), parseMember(id, member && decodeFirestoreFields(member.fields))?.personId);
  }

  // Storage download URLs carry their own access token; they only come from rule-protected documents.
  loadImage(reference: string) { return loadImageReference(reference); }
}
