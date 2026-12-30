// What the photo-analysis Cloud Function does to the archive: the same checks and writes as the
// app's background jobs (useBackgroundFaceRecognition, useBackgroundPhotoSimilarity,
// useAutomaticPhotoSuggestions), using the app's own code for validity and suggestions.
import { FieldValue, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { SFACE_MODEL_ID } from '../../services/faceRecognition';
import { createSimilarityIndex, similaritySourceRevision, validSimilarityIndex } from '../../services/sceneEmbedding';
import { validFaceIndex } from '../../utils/faceMatching';
import { applyAutomaticPhotoSuggestions } from '../../utils/automaticPhotoSuggestions';
import { PHOTO_INDEX_COLLECTION, withIndexes } from '../../utils/photoIndexes';
import type { FaceRecognitionIndex, FamilyTreePerson, Photo } from '../../types';
import type { AnalysisResult } from './browser';

/** After this many failed tries on the same original scan, the server leaves that photo alone. */
export const MAX_ATTEMPTS = 3;

export type Analyzer = (bytes: Buffer, type: string, need: { faces: boolean; scene: boolean }) => Promise<AnalysisResult>;
export type ServerAnalysis = { source: string; attempts: number; error: string; at: number };
type StoredPhoto = Photo & { serverAnalysis?: ServerAnalysis };

/** A photo record with its search data from photoIndexes (a record not yet migrated keeps its own). */
const hydrate = (data: DocumentData | undefined, index: DocumentData | undefined) =>
  withIndexes(data as StoredPhoto, index);

/** The photo with its search data, for the trigger on photo records. */
export async function loadIndexedPhoto(db: Firestore, id: string, data: DocumentData): Promise<StoredPhoto> {
  const index = await db.collection(PHOTO_INDEX_COLLECTION).doc(id).get();
  return hydrate({ id, ...data }, index.exists ? index.data() : undefined);
}

/** Every photo with its search data. */
async function loadIndexedPhotos(db: Firestore) {
  const [all, indexes] = await Promise.all([db.collection('photos').get(), db.collection(PHOTO_INDEX_COLLECTION).get()]);
  const byId = new Map(indexes.docs.map(doc => [doc.id, doc.data()]));
  return all.docs.map(doc => ({ doc, photo: hydrate(doc.data(), byId.get(doc.id)) }));
}

const sourceKey = (photo: Photo) => `${similaritySourceRevision(photo)}|${photo.originalUrl}`;
export const needs = (photo: StoredPhoto) => ({
  faces: !validFaceIndex(photo.faceRecognition, SFACE_MODEL_ID),
  scene: !validSimilarityIndex(photo),
});
/** Failed too often on this exact original: counts as done, like a failed browser job. */
export const gaveUp = (photo: StoredPhoto) => photo.serverAnalysis?.source === sourceKey(photo) && photo.serverAnalysis.attempts >= MAX_ATTEMPTS;
/** The faces wait while the page has not used the name in the photo's file, which counts for more than a likeness. The server does not read file details. */
const waitingFor = ({ autoSuggestions: waiting }: Photo) => ({ faces: Boolean(waiting?.faces && !waiting.file), metadata: Boolean(waiting?.metadata) });
const indexed = (photo: StoredPhoto) => { const need = needs(photo); return gaveUp(photo) || (!need.faces && !need.scene); };
/**
 * Whether a write to this photo is worth a run of analyzeNewPhoto: something is still to be analysed
 * (a new photo, a replaced original, a removed index, a retry), or automatic suggestions are waiting.
 * Edits to an analysed photo's date, place, description or tags are not: the analysis only looks at the image.
 */
export const worthARun = (photo: StoredPhoto) => {
  const { faces, metadata } = waitingFor(photo);
  return !indexed(photo) || faces || metadata;
};

async function download(url: string): Promise<{ bytes: Buffer; type: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Could not read the original photo (HTTP ${response.status}).`);
  return { bytes: Buffer.from(await response.arrayBuffer()), type: response.headers.get('content-type') || 'image/jpeg' };
}

/**
 * Computes whatever is missing for one photo (face signatures, scene fingerprint) and saves it,
 * unless the original changed meanwhile. Returns what happened, for logging.
 */
export async function analyzePhoto(db: Firestore, id: string, analyze: Analyzer): Promise<'gone' | 'done' | 'skipped' | 'analyzed' | 'failed'> {
  const reference = db.collection('photos').doc(id);
  const indexReference = db.collection(PHOTO_INDEX_COLLECTION).doc(id);
  const [snapshot, indexSnapshot] = await Promise.all([reference.get(), indexReference.get()]);
  if (!snapshot.exists) return 'gone';
  const photo = hydrate(snapshot.data(), indexSnapshot.exists ? indexSnapshot.data() : undefined);
  const need = needs(photo);
  if (!need.faces && !need.scene) return 'done';
  if (!photo.originalUrl || gaveUp(photo)) return 'skipped';
  const source = sourceKey(photo);
  try {
    const { bytes, type } = await download(photo.originalUrl);
    const result = await analyze(bytes, type, need);
    const faceIndex: FaceRecognitionIndex | undefined = need.faces ? { modelId: SFACE_MODEL_ID, faces: result.faces || [] } : undefined;
    if (faceIndex && !validFaceIndex(faceIndex, SFACE_MODEL_ID)) throw new Error('Invalid face recognition result.');
    if (need.scene && !result.descriptor) throw new Error('No scene fingerprint was produced.');
    await db.runTransaction(async transaction => {
      const [current, currentIndex] = await Promise.all([transaction.get(reference), transaction.get(indexReference)]);
      if (!current.exists) return;
      const latest = hydrate(current.data(), currentIndex.exists ? currentIndex.data() : undefined);
      if (sourceKey(latest) !== source) return; // replaced meanwhile: the next trigger analyses the new scan
      const indexes: Record<string, unknown> = {};
      // Never overwrite a valid index the app saved in the meantime.
      if (faceIndex && !validFaceIndex(latest.faceRecognition, SFACE_MODEL_ID)) indexes.faceRecognition = faceIndex;
      if (need.scene && !validSimilarityIndex(latest)) indexes.similarityIndex = createSimilarityIndex(latest, result.descriptor!);
      if (Object.keys(indexes).length) {
        // A record not yet migrated moves its other index along, since the index record now wins.
        if (!currentIndex.exists) for (const field of ['faceRecognition', 'similarityIndex'] as const) if (!(field in indexes) && latest[field]) indexes[field] = latest[field];
        transaction.set(indexReference, { ...indexes, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
      if (latest.serverAnalysis) transaction.update(reference, { serverAnalysis: FieldValue.delete() });
    });
    return 'analyzed';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not analyse photo ${id}:`, message);
    await db.runTransaction(async transaction => {
      const current = await transaction.get(reference);
      if (!current.exists) return;
      const latest = current.data() as StoredPhoto;
      if (sourceKey(latest) !== source) return;
      const attempts = latest.serverAnalysis?.source === source ? latest.serverAnalysis.attempts + 1 : 1;
      transaction.update(reference, { serverAnalysis: { source, attempts, error: message.slice(0, 500), at: Date.now() } satisfies ServerAnalysis });
    }).catch(() => {});
    return 'failed';
  }
}

/**
 * Applies automatic suggestions for photos uploaded with them turned on, once the whole archive is
 * indexed (as the app waits for its jobs to finish), so every reference face and scene is available.
 * Returns how many photos received suggestions.
 */
export async function applyPendingSuggestions(db: Firestore): Promise<number> {
  const [faces, metadata] = await Promise.all([
    // All of them, as most photos have no `file` to ask for, and one that waits for the page must not hide another.
    db.collection('photos').where('autoSuggestions.faces', '==', true).select('autoSuggestions').get(),
    db.collection('photos').where('autoSuggestions.metadata', '==', true).limit(1).get(),
  ]);
  if (metadata.empty && !faces.docs.some(doc => waitingFor(doc.data() as Photo).faces)) return 0;
  const [all, treeSnapshot] = await Promise.all([loadIndexedPhotos(db), db.collection('archive').doc('familyTree').get()]);
  const photos = all.map(entry => entry.photo);
  if (!photos.every(indexed)) return 0; // the next analysis or the daily run comes back to it
  const people = ((treeSnapshot.data()?.people as FamilyTreePerson[] | undefined) || []);
  let applied = 0;
  for (const { doc, photo } of all) {
    const domains = waitingFor(photo);
    if (!domains.faces && !domains.metadata) continue;
    const next = applyAutomaticPhotoSuggestions(photo, photos, people, domains);
    if (next === photo) continue;
    const update: Record<string, unknown> = {};
    for (const field of ['faceTags', 'people', 'autoSuggestions', 'dateOfPhoto', 'location', 'aiMetadata'] as const) {
      if (JSON.stringify(next[field]) !== JSON.stringify(photo[field])) update[field] = next[field] ?? FieldValue.delete();
    }
    if (!Object.keys(update).length) continue;
    Object.assign(update, { changedBy: 'server', changedVia: 'server' }); // for the change history
    // Only if nobody changed the photo since it was read; otherwise the next run decides again.
    try { await doc.ref.update(update, { lastUpdateTime: doc.updateTime }); applied++; }
    catch (error) { console.warn(`Suggestions for photo ${doc.id} were not saved; the photo changed meanwhile.`, error); }
  }
  return applied;
}

/** Photos that still need analysis, oldest upload first. */
export async function pendingPhotoIds(db: Firestore): Promise<string[]> {
  return (await loadIndexedPhotos(db)).map(entry => entry.photo)
    .filter(photo => !indexed(photo) && photo.originalUrl)
    .sort((a, b) => (a.uploadDate || 0) - (b.uploadDate || 0))
    .map(photo => photo.id);
}
