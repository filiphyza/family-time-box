#!/usr/bin/env node
// One-off: move each photo's search data (faceRecognition, similarityIndex) out of its record in
// `photos` into its own record in `photoIndexes`, so the gallery stops downloading it. The app,
// the analysis functions and the connector read photoIndexes first and fall back to the old
// fields, so the archive keeps working before, during and after this runs.
//
// Deploy the new rules and functions BEFORE running it (firebase deploy --only firestore:rules,functions):
// the old analysis function would take each emptied record for a new photo and analyse it again.
//
//   node scripts/migrate-photo-indexes.mjs --key <service-account.json>            (dry run)
//   node scripts/migrate-photo-indexes.mjs --key <service-account.json> --apply    (write)
//
// Safe to re-run: records already moved are skipped. Each photo moves in its own transaction, so
// edits made in the app meanwhile are kept.
import fs from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const apply = args.includes('--apply');
const keyFile = option('key') || process.env.GOOGLE_APPLICATION_CREDENTIALS;
if (!keyFile || !fs.existsSync(keyFile)) {
  console.error('Pass --key <service-account.json> (Firebase console > Project settings > Service accounts > Generate new private key).');
  process.exit(1);
}

initializeApp({ credential: cert(JSON.parse(fs.readFileSync(keyFile, 'utf8'))) });
const db = getFirestore();
const FIELDS = ['faceRecognition', 'similarityIndex'];

const photos = await db.collection('photos').get();
const pending = photos.docs.filter(doc => FIELDS.some(field => doc.get(field) !== undefined));
console.log(`${photos.size} photos, ${pending.length} still carry search data in their record.`);
if (!apply) { console.log('Dry run: nothing written. Add --apply to move it.'); process.exit(0); }

let moved = 0, failed = 0;
const migrate = async snapshot => {
  const photoRef = snapshot.ref;
  const indexRef = db.collection('photoIndexes').doc(snapshot.id);
  await db.runTransaction(async tx => {
    const [photo, index] = await Promise.all([tx.get(photoRef), tx.get(indexRef)]);
    if (!photo.exists) return;
    const inline = Object.fromEntries(FIELDS.filter(field => photo.get(field) !== undefined).map(field => [field, photo.get(field)]));
    if (!Object.keys(inline).length) return;
    // An existing index record is newer than the copy in the photo record: keep it.
    if (!index.exists) tx.set(indexRef, { ...inline, updatedAt: FieldValue.serverTimestamp() });
    tx.update(photoRef, Object.fromEntries(Object.keys(inline).map(field => [field, FieldValue.delete()])));
  });
};

const queue = [...pending];
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let snapshot; (snapshot = queue.shift());) {
    try { await migrate(snapshot); moved++; }
    catch (error) { failed++; console.error(`Photo ${snapshot.id}:`, error.message); }
    if ((moved + failed) % 100 === 0) console.log(`${moved + failed} of ${pending.length}…`);
  }
}));

// Index records written before updatedAt existed would be invisible to the app's incremental sync.
const indexes = await db.collection('photoIndexes').get();
const undated = indexes.docs.filter(doc => !doc.get('updatedAt'));
for (let i = 0; i < undated.length; i += 400) {
  const batch = db.batch();
  for (const doc of undated.slice(i, i + 400)) batch.update(doc.ref, { updatedAt: FieldValue.serverTimestamp() });
  await batch.commit();
}

console.log(`Done: ${moved} moved, ${failed} failed${undated.length ? `, ${undated.length} index records dated` : ''}.${failed ? ' Run again to retry the failed ones.' : ''}`);
process.exit(failed ? 1 : 0);
