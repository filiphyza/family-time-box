import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ArchiveDocument, FamilyTreeData, FamilyTreeSuggestions, Photo } from '../../types';
import { emptyFamilyTree, validateFamilyTree } from '../../utils/familyTree';

/**
 * A photo as the connector sees it: everything the app stores except the derived
 * face embeddings and scene fingerprints. Those are large, useless to a language model
 * and biometric, so they never leave the data source.
 */
export interface DetectedFaceBox { id: string; x: number; y: number; width: number; height: number } // Percent of the image.

export type ArchivePhoto = Omit<Photo, 'faceRecognition' | 'similarityIndex' | 'duplicateCheck' | 'isRestoring'> & {
  detectedFaceCount?: number; // Faces the on-device detector found, named or not.
  detectedFaces?: DetectedFaceBox[]; // Their boxes; the embeddings are dropped.
  detailsUnread?: true; // The file details could not be read, so nobody knows whether there are any.
};

export type ImageVariant = 'thumbnail' | 'restored' | 'original';

export interface ArchiveImage { data: Buffer; mimeType: string }

/**
 * Field paths (dots for nested fields) to new values; `undefined` deletes the field. A photo's patch may also have
 * `fileDetails.<scanId>.<field>`: that goes to its record in photoFiles.
 */
export type FieldPatch = Record<string, unknown>;
export type FieldValues = [path: string[], value: unknown][];

/** What of a photo's patch goes to the photo and its notes, and what to its file details, as paths in their record. */
export const splitPatch = (patch: FieldPatch): { photo: FieldPatch; details: FieldValues } => {
  const photo: FieldPatch = {}, details: FieldValues = [];
  for (const [path, value] of Object.entries(patch)) {
    if (path.split('.')[0] !== 'fileDetails') { photo[path] = value; continue; }
    // The id of a scan can have dots, the name of a field has none.
    const [, scanId, field] = /^fileDetails\.(.+)\.([^.]+)$/s.exec(path) ?? [];
    if (!scanId) throw new Error(`"${path}" is no path of a file detail (fileDetails.<scanId>.<field>).`);
    details.push([['scans', scanId, field], value]);
  }
  return { photo, details };
};

/** The values as one nested record; the deleted ones are not in it. */
export const nested = (values: FieldValues): Record<string, any> => {
  const body: Record<string, any> = {};
  for (const [path, value] of values) {
    if (value === undefined) continue;
    let target = body;
    for (const part of path.slice(0, -1)) target = target[part] ??= {};
    target[path[path.length - 1]] = value;
  }
  return body;
};

/** Without them a change would be planned as if there were none. Keeps the code, by which the Admin SDK decides whether to try again. */
export const detailsUnreadable = (cause: unknown): never => {
  const { message, code } = cause as Error & { code?: unknown };
  throw Object.assign(new Error(`The file details of this photo cannot be read, so nothing was changed. ${message}`, { cause }), code === undefined ? {} : { code });
};
/** For reading, the photos are worth more than their file details; they are marked with `detailsUnread`. */
export const withoutDetails = (error: unknown): undefined => { console.warn('The file details cannot be read. The photos are shown without them.', (error as Error).message); };

/** There is no such photo, or no longer. */
export class PhotoGone extends Error {
  constructor(id: string) { super(`No photo with id "${id}".`); }
}

/**
 * Writes suggestions and document details. Each update reads the current record, lets `plan` decide the change, and
 * writes only those fields, and only if nobody changed the record in between (else it retries). A photo's plan can also
 * be null: nothing to do, so nothing is written or backed up.
 */
export interface SuggestionWriter {
  updatePhoto(id: string, plan: (photo: ArchivePhoto) => FieldPatch | null): Promise<{ before: ArchivePhoto; patch: FieldPatch | null }>;
  updateDocument(id: string, plan: (document: ArchiveDocument) => FieldPatch): Promise<void>;
  loadTreeSuggestions(): Promise<FamilyTreeSuggestions>;
  updateTreeSuggestions(plan: (current: FamilyTreeSuggestions) => FamilyTreeSuggestions): Promise<FamilyTreeSuggestions>;
}

/**
 * Adds new photos and documents, as the app does: the images go to storage first, then the
 * record is created (only if no record with that id exists).
 */
export interface ArchiveUploader {
  uploadImage(objectPath: string, bytes: Buffer, contentType: string): Promise<string>;
  /** With its file details, if it has some. False: stored without them, as they cannot be saved. */
  createPhoto(record: Record<string, unknown>): Promise<boolean>;
  createDocument(record: ArchiveDocument): Promise<void>;
}

/** Where the archive comes from. Only sources with a `writer` accept changes, only those with an `uploader` new photos and documents. */
export interface ArchiveSource {
  readonly description: string;
  loadPhotos(): Promise<ArchivePhoto[]>;
  loadDocuments(): Promise<ArchiveDocument[]>;
  loadFamilyTree(): Promise<FamilyTreeData>;
  loadImage(reference: string): Promise<ArchiveImage>;
  readonly writer?: SuggestionWriter;
  /** Why there is no `writer`, for a source that is not a folder. */
  readonly refusal?: string;
  readonly uploader?: ArchiveUploader;
}

export const toArchivePhoto = (raw: Record<string, unknown>): ArchivePhoto => {
  const { faceRecognition, similarityIndex, duplicateCheck, isRestoring, ...rest } = raw as Partial<Photo> & Record<string, unknown>;
  const photo = rest as unknown as ArchivePhoto;
  photo.people = Array.isArray(photo.people) ? photo.people : [];
  photo.tags = Array.isArray(photo.tags) ? photo.tags : [];
  photo.faceTags = Array.isArray(photo.faceTags) ? photo.faceTags : [];
  photo.description = typeof photo.description === 'string' ? photo.description : '';
  photo.dateOfPhoto = typeof photo.dateOfPhoto === 'string' ? photo.dateOfPhoto : '';
  const faces = (faceRecognition as Photo['faceRecognition'])?.faces;
  if (Array.isArray(faces)) {
    photo.detectedFaceCount = faces.length;
    photo.detectedFaces = faces.map(({ id, x, y, width, height }) => ({ id, x, y, width, height }));
  }
  return photo;
};

export const toFamilyTree = (raw: unknown): FamilyTreeData => {
  if (!raw) return emptyFamilyTree();
  try {
    return validateFamilyTree(raw);
  } catch {
    // An unexpected tree shape should not hide the archive; show it as stored.
    const tree = raw as Partial<FamilyTreeData>;
    return { rootId: tree.rootId ?? null, people: tree.people ?? [], families: tree.families ?? [] };
  }
};

export const imageReference = (photo: ArchivePhoto, variant: ImageVariant): string | undefined =>
  variant === 'thumbnail' ? photo.thumbnailUrl : variant === 'restored' ? photo.restoredUrl : photo.originalUrl;

const mimeFromName = (name: string): string => {
  const extension = path.extname(name.split('?')[0]).toLowerCase();
  return ({ '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' } as Record<string, string>)[extension] || 'image/jpeg';
};

/** Reads data: URLs and http(s) URLs; anything else is a path inside `folderRoot`. */
export const loadImageReference = async (reference: string, folderRoot?: string): Promise<ArchiveImage> => {
  const dataUrl = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(reference);
  if (dataUrl) {
    const [, mimeType = 'image/jpeg', base64, body] = dataUrl;
    return { mimeType, data: base64 ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body)) };
  }
  if (/^https?:\/\//i.test(reference)) {
    const response = await fetch(reference);
    if (!response.ok) throw new Error(`Image download failed (HTTP ${response.status}).`);
    const mimeType = (response.headers.get('content-type') || '').split(';')[0] || mimeFromName(new URL(reference).pathname);
    return { mimeType, data: Buffer.from(await response.arrayBuffer()) };
  }
  if (!folderRoot) throw new Error('This image is stored as a local file, but the archive is not a folder.');
  const root = path.resolve(folderRoot);
  const file = path.resolve(root, reference);
  if (file !== root && !file.startsWith(root + path.sep)) throw new Error('Image path points outside the archive folder.');
  return { mimeType: mimeFromName(file), data: await readFile(file) };
};

/** Keeps the archive in memory for a short while so a burst of tool calls reads it once. */
export class CachedArchive {
  private photos?: { at: number; value: Promise<ArchivePhoto[]> };
  private documents?: { at: number; value: Promise<ArchiveDocument[]> };
  private tree?: { at: number; value: Promise<FamilyTreeData> };

  constructor(readonly source: ArchiveSource, private readonly ttlMs = 60_000, private readonly now = () => Date.now()) {}

  private fresh<T>(entry: { at: number; value: Promise<T> } | undefined): entry is { at: number; value: Promise<T> } {
    return !!entry && this.now() - entry.at < this.ttlMs;
  }

  loadPhotos(): Promise<ArchivePhoto[]> {
    if (!this.fresh(this.photos)) {
      const value = this.source.loadPhotos();
      this.photos = { at: this.now(), value };
      value.catch(() => { if (this.photos?.value === value) this.photos = undefined; });
    }
    return this.photos!.value;
  }

  loadDocuments(): Promise<ArchiveDocument[]> {
    if (!this.fresh(this.documents)) {
      const value = this.source.loadDocuments();
      this.documents = { at: this.now(), value };
      value.catch(() => { if (this.documents?.value === value) this.documents = undefined; });
    }
    return this.documents!.value;
  }

  /** `latest` skips the cache: a person confirmed a moment ago has to be there when planning a change. */
  loadFamilyTree(latest = false): Promise<FamilyTreeData> {
    if (latest || !this.fresh(this.tree)) {
      const value = this.source.loadFamilyTree();
      this.tree = { at: this.now(), value };
      value.catch(() => { if (this.tree?.value === value) this.tree = undefined; });
    }
    return this.tree!.value;
  }

  loadImage(reference: string) { return this.source.loadImage(reference); }

  /** Forget cached data, e.g. before planning a write or after one. */
  invalidate() { this.photos = undefined; this.documents = undefined; this.tree = undefined; }
}
