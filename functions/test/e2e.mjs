// End-to-end check of the photo-analysis function against the Firebase emulators (needs Java):
//   npm run test:functions
// Uses a public-domain test portrait (the same fixture as tests/face-recognition.spec.mjs).
import http from 'node:http';
import { createHash } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const response = await fetch('https://raw.githubusercontent.com/ageitgey/face_recognition/e15120e6ba08cde1216607d2eb27e0eb0f0ea37c/examples/obama.jpg');
const image = Buffer.from(await response.arrayBuffer());
if (createHash('sha256').update(image).digest('hex') !== '0930e3aa8cae5920329c0c8cbc6a2ab70f47b0e67b432875beaa95cbf7e741f6') throw new Error('Unexpected test image');
const server = http.createServer((q, r) => q.url === '/portrait.jpg' ? r.writeHead(200, { 'content-type': 'image/jpeg' }).end(image) : r.writeHead(404).end());
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
initializeApp({ projectId: 'demo-ftb' });
const db = getFirestore();
const photo = (id, extra) => ({ id, fileName: `${id}.jpg`, originalUrl: `${base}/portrait.jpg`, uploadDate: Date.now(), dateOfPhoto: '', location: '',
  description: '', people: [], tags: [], faceTags: [], isRestoring: false, ...extra });
let failed = false;
const waitFor = async (id, test, label, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Search data lives in photoIndexes; the rest of the photo in its record.
    const [record, index] = await Promise.all([db.doc(`photos/${id}`).get(), db.doc(`photoIndexes/${id}`).get()]);
    const data = record.exists ? { ...record.data(), ...index.data() } : undefined;
    if (data && test(data)) { console.log('PASS', label); return data; }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  console.log('FAIL', label); failed = true; return undefined;
};

// 1. A new photo gets face signatures and a scene fingerprint.
await db.doc('photos/p1').set(photo('p1', { dateOfPhoto: '2009', location: 'Washington' }));
const p1 = await waitFor('p1', d => d.faceRecognition?.faces?.length === 1 && d.similarityIndex?.descriptor, 'a new photo is analysed');
const record = (await db.doc('photos/p1').get()).data();
if (record.faceRecognition || record.similarityIndex) { console.log('FAIL search data stays out of the photo record'); failed = true; } else console.log('PASS search data stays out of the photo record');
// 2. With the face confirmed, a later upload with automatic suggestions gets the name, date and place.
if (p1) {
  const face = p1.faceRecognition.faces[0];
  await db.doc('photos/p1').update({ people: ['Test Person'], faceTags: [{ id: 't1', name: 'Test Person', x: face.x + face.width / 2, y: face.y + face.height / 2 }] });
  await db.doc('photos/p2').set(photo('p2', { autoSuggestions: { faces: true, metadata: true } }));
  await waitFor('p2', d => d.autoSuggestions?.faces === false && d.faceTags?.some(tag => tag.name === 'Test Person' && tag.aiSuggested)
    && d.dateOfPhoto === '2009' && d.location === 'Washington', 'automatic suggestions are applied');
}
// 3. An unreadable original is tried three times, then left alone.
await db.doc('photos/p3').set(photo('p3', { originalUrl: `${base}/missing.jpg` }));
await waitFor('p3', d => d.serverAnalysis?.attempts === 3, 'an unreadable photo is tried 3 times');
await new Promise(resolve => setTimeout(resolve, 8000));
if ((await db.doc('photos/p3').get()).data().serverAnalysis.attempts !== 3) { console.log('FAIL no further attempts'); failed = true; } else console.log('PASS no further attempts');
// 4. A removed fingerprint is computed again (on the next change to the photo).
await db.doc('photoIndexes/p1').update({ similarityIndex: FieldValue.delete() });
await db.doc('photos/p1').update({ description: 'changed' });
await waitFor('p1', d => d.similarityIndex?.descriptor, 'a removed fingerprint is recomputed');
// 5. A record not yet migrated keeps its own search data; the function does not analyse it again.
await db.doc('photos/p4').set(photo('p4', { faceRecognition: p1.faceRecognition, similarityIndex: (await db.doc('photoIndexes/p1').get()).data().similarityIndex }));
await new Promise(resolve => setTimeout(resolve, 8000));
if ((await db.doc('photoIndexes/p4').get()).exists) { console.log('FAIL a migrated-in-place photo is analysed again'); failed = true; } else console.log('PASS a record not yet migrated is not analysed again');

server.close();
process.exit(failed ? 1 : 0);
