// What the photo-analysis Cloud Function does to the archive: the same checks and writes as the
// app's background jobs (useBackgroundFaceRecognition, useBackgroundPhotoSimilarity,
// useAutomaticPhotoSuggestions), using the app's own code for validity and suggestions.
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { SFACE_MODEL_ID } from '../../services/faceRecognition';
import { createSimilarityIndex, similaritySourceRevision, validSimilarityIndex } from '../../services/sceneEmbedding';
import { validFaceIndex } from '../../utils/faceMatching';
import { applyAutomaticPhotoSuggestions } from '../../utils/automaticPhotoSuggestions';
import type { FaceRecognitionIndex, FamilyTreePerson, Photo } from '../../types';
import type { AnalysisResult } from './browser';

/** After this many failed tries on the same original scan, the server leaves that photo alone. */
export const MAX_ATTEMPTS = 3;

export type Analyzer = (bytes: Buffer, type: string, need: { faces: boolean; scene: boolean }) => Promise<AnalysisResult>;
export type ServerAnalysis = { source: string; attempts: number; error: string; at: number };
type StoredPhoto = Photo & { serverAnalysis?: ServerAnalysis };

const sourceKey = (photo: Photo) => `${similaritySourceRevision(photo)}|${photo.originalUrl}`;
export const needs = (photo: StoredPhoto) => ({
  faces: !validFaceIndex(photo.faceRecognition, SFACE_MODEL_ID),
  scene: !validSimilarityIndex(photo),
});
/** Failed too often on this exact original: counts as done, like a failed browser job. */
export const gaveUp = (photo: StoredPhoto) => photo.serverAnalysis?.source === sourceKey(photo) && photo.serverAnalysis.attempts >= MAX_ATTEMPTS;
const indexed = (photo: StoredPhoto) => { const need = needs(photo); return gaveUp(photo) || (!need.faces && !need.scene); };
/**
 * Whether a write to this photo is worth a run of analyzeNewPhoto: something is still to be analysed
 * (a new photo, a replaced original, a removed index, a retry), or automatic suggestions are waiting.
 * Edits to an analysed photo's date, place, description or tags are not: the analysis only looks at the image.
 */
export const worthARun = (photo: StoredPhoto) =>
  !indexed(photo) || Boolean(photo.autoSuggestions?.faces || photo.autoSuggestions?.metadata);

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
  const snapshot = await reference.get();
  if (!snapshot.exists) return 'gone';
  const photo = snapshot.data() as StoredPhoto;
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
      const current = await transaction.get(reference);
      if (!current.exists) return;
      const latest = current.data() as StoredPhoto;
      if (sourceKey(latest) !== source) return; // replaced meanwhile: the next trigger analyses the new scan
      const update: Record<string, unknown> = {};
      // Never overwrite a valid index the app saved in the meantime.
      if (faceIndex && !validFaceIndex(latest.faceRecognition, SFACE_MODEL_ID)) update.faceRecognition = faceIndex;
      if (need.scene && !validSimilarityIndex(latest)) update.similarityIndex = createSimilarityIndex(latest, result.descriptor!);
      if (latest.serverAnalysis) update.serverAnalysis = FieldValue.delete();
      if (Object.keys(update).length) transaction.update(reference, update);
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
    db.collection('photos').where('autoSuggestions.faces', '==', true).limit(1).get(),
    db.collection('photos').where('autoSuggestions.metadata', '==', true).limit(1).get(),
  ]);
  if (faces.empty && metadata.empty) return 0;
  const [all, treeSnapshot] = await Promise.all([db.collection('photos').get(), db.collection('archive').doc('familyTree').get()]);
  const photos = all.docs.map(doc => doc.data() as StoredPhoto);
  if (!photos.every(indexed)) return 0; // the next analysis or the daily run comes back to it
  const people = ((treeSnapshot.data()?.people as FamilyTreePerson[] | undefined) || []);
  let applied = 0;
  for (const doc of all.docs) {
    const photo = doc.data() as StoredPhoto;
    if (!photo.autoSuggestions?.faces && !photo.autoSuggestions?.metadata) continue;
    const domains = { faces: Boolean(photo.autoSuggestions.faces), metadata: Boolean(photo.autoSuggestions.metadata) };
    const next = applyAutomaticPhotoSuggestions(photo, photos, people, domains);
    if (next === photo) continue;
    const update: Record<string, unknown> = {};
    for (const field of ['faceTags', 'people', 'autoSuggestions', 'dateOfPhoto', 'location', 'aiMetadata'] as const) {
      if (JSON.stringify(next[field]) !== JSON.stringify(photo[field])) update[field] = next[field] ?? FieldValue.delete();
    }
    if (!Object.keys(update).length) continue;
    // Only if nobody changed the photo since it was read; otherwise the next run decides again.
    try { await doc.ref.update(update, { lastUpdateTime: doc.updateTime }); applied++; }
    catch (error) { console.warn(`Suggestions for photo ${doc.id} were not saved; the photo changed meanwhile.`, error); }
  }
  return applied;
}

/** Photos that still need analysis, oldest upload first. */
export async function pendingPhotoIds(db: Firestore): Promise<string[]> {
  const all = await db.collection('photos').get();
  return all.docs.map(doc => doc.data() as StoredPhoto)
    .filter(photo => !indexed(photo) && photo.originalUrl)
    .sort((a, b) => (a.uploadDate || 0) - (b.uploadDate || 0))
    .map(photo => photo.id);
}
