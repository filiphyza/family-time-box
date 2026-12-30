// The change history through the real triggers, on the Firebase emulators (needs Java): npm run test:history-triggers
// Documents, file details, people and suggestions only, so that the photo analysis with its browser stays out of it.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run this with the emulators only: npm run test:history-triggers');
initializeApp({ projectId: 'demo-ftb' });
const db = getFirestore(), EVA = 'eva@example.com', signed = { changedBy: EVA, changedVia: 'app' };
let failed = false;
const expect = async (label, targetId, actions, test = () => true) => {
  let entries = [];
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 500))) {
    entries = (await db.collection('history').where('targetId', '==', targetId).get()).docs.map(doc => doc.data()).sort((a, b) => a.at - b.at);
    if (entries.length >= actions.length) break;
  }
  const right = entries.map(entry => entry.action).join() === actions.join() && test(entries);
  console.log(right ? 'PASS' : 'FAIL', label, right ? '' : JSON.stringify(entries));
  failed ||= !right;
};

await db.doc(`members/${EVA}`).set({ role: 'editor', personId: 'cousin', addedAt: 1, changedBy: 'server', changedVia: 'script' });
await expect('someone gets access', EVA, ['created'], ([entry]) => entry.kind === 'member' && entry.by === null && entry.via === 'script');

const letter = db.doc('documents/letter');
await letter.set({ id: 'letter', name: 'Letter', pages: [], ...signed });
await letter.update({ name: 'Card', ...signed });
await letter.update({ deletingBy: EVA, changedVia: 'app' });
await letter.delete();
await expect('a document is added, changed and deleted, each once and in order', 'letter', ['created', 'changed', 'deleted'], entries =>
  entries.every(entry => entry.by === EVA && entry.byPersonId === 'cousin' && entry.via === 'app')
  && JSON.stringify(entries[1].changes) === JSON.stringify([{ field: 'name', before: 'Letter', after: 'Card' }]) && entries[2].record.name === 'Card');

await db.doc('photoFiles/scan').set({ scans: { s: { comment: 'x' } }, ...signed });
await expect('the file details of a photo', 'scan', ['created'], ([entry]) => entry.kind === 'file' && entry.targets.includes('photo:scan'));

await db.doc('archive/familyTree').set({ rootId: 'a', people: [{ id: 'a', name: 'Anna' }], families: [], ...signed });
await expect('a person of the tree', 'a', ['created'], ([entry]) => entry.kind === 'person' && entry.label === 'Anna');

await db.doc('suggestions/s').set({ id: 's', kind: 'document', targetId: 'letter', field: 'date', value: '1950', by: EVA, status: 'waiting' });
await expect('a suggestion', 's', ['created'], ([entry]) => entry.by === EVA && entry.targets.includes('document:letter'));
process.exit(failed ? 1 : 0);
