// Family Time Box photo analysis on the server: face signatures, scene fingerprints and automatic
// suggestions are computed when a photo is added or changed, and caught up daily, without the app open.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { analyzePhoto, applyPendingSuggestions, pendingPhotoIds } from './archive';
import { analyzeImage } from './browser';

initializeApp();
const db = getFirestore();

// Run next to the Firestore database: us-central1 for nam5/us-central1, europe-west1 for eur3 (set in functions/.env).
const region = process.env.ANALYSIS_REGION || 'us-central1';
const machine = { region, memory: '2GiB' as const, cpu: 1, concurrency: 1 };

export const analyzeNewPhoto = onDocumentWritten({ ...machine, document: 'photos/{photoId}', timeoutSeconds: 300, maxInstances: 3, retry: false }, async event => {
  if (!event.data?.after.exists) return;
  const id = event.params.photoId;
  const outcome = await analyzePhoto(db, id, analyzeImage);
  if (outcome === 'analyzed') console.log(`Analysed photo ${id}.`);
  const applied = await applyPendingSuggestions(db);
  if (applied) console.log(`Applied automatic suggestions to ${applied} photo(s).`);
});

// Daily catch-up: photos that arrived while the function was busy or failed, and the archive from before this existed.
export const analyzeArchive = onSchedule({ ...machine, schedule: 'every day 03:17', timeZone: 'Europe/Bratislava', timeoutSeconds: 1800, maxInstances: 1, retryCount: 0 }, async () => {
  const deadline = Date.now() + 1500_000;
  const ids = await pendingPhotoIds(db);
  let analysed = 0;
  for (const id of ids) {
    if (Date.now() > deadline) break;
    if (await analyzePhoto(db, id, analyzeImage) === 'analyzed') analysed++;
  }
  const applied = await applyPendingSuggestions(db);
  console.log(`Daily analysis: ${analysed} of ${ids.length} waiting photo(s) analysed; suggestions applied to ${applied}.`);
});
