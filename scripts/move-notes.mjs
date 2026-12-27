#!/usr/bin/env node
// One-off: moves the internal notes out of the photos and documents, which relatives can read, into records that
// only editors can (utils/privateNotes.ts). The app and the connector read both places, so it can run at any time after:
//   1. the rules, 2. the functions (or the history calls every move a change), 3. the app.
//
//   node scripts/move-notes.mjs --key <service-account.json>            (dry run: counts)
//   node scripts/move-notes.mjs --key <service-account.json> --apply    (write)
//
// Before writing it saves all the notes to a file next to the key. Safe to re-run: each one moves in its own
// transaction, so edits made in the app meanwhile are kept.
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const args = process.argv.slice(2), apply = args.includes('--apply');
const keyFile = args.includes('--key') ? args[args.indexOf('--key') + 1] : undefined;
if (!keyFile || !fs.existsSync(keyFile)) {
  console.error('Pass --key <service-account.json> (Firebase console > Project settings > Service accounts > Generate new private key).');
  process.exit(1);
}
initializeApp({ credential: cert(JSON.parse(fs.readFileSync(keyFile, 'utf8'))) });
const db = getFirestore();

const pending = [];
for (const [from, to] of [['photos', 'photoNotes'], ['documents', 'documentNotes']]) {
  const { docs } = await db.collection(from).select('notes').get(), carrying = docs.filter(doc => doc.get('notes') !== undefined);
  console.log(`${from}: ${docs.length}, still carrying notes: ${carrying.length}, of these with text: ${carrying.filter(doc => doc.get('notes')).length}`);
  pending.push(...carrying.map(doc => ({ ref: doc.ref, target: db.collection(to).doc(doc.id), notes: doc.get('notes') })));
}
if (!apply) { console.log('Dry run: nothing written. Add --apply to move them.'); process.exit(0); }
if (!pending.length) process.exit(0);

const copy = path.join(path.dirname(path.resolve(keyFile)), `notes-before-move-${Date.now()}.json`);
fs.writeFileSync(copy, JSON.stringify(Object.fromEntries(pending.map(({ ref, notes }) => [ref.path, notes])), null, 1));
console.log(`All notes saved to ${copy}`);

const signature = { changedBy: 'script', changedVia: 'script' };
let failed = 0, done = 0;
const queue = [...pending];
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let item; (item = queue.shift());) {
    const { ref, target } = item;
    try {
      await db.runTransaction(async tx => {
        const [record, stored] = await Promise.all([tx.get(ref), tx.get(target)]), notes = record.get('notes');
        if (notes === undefined) return;
        // Notes that are there already are newer.
        if (notes && !stored.exists) tx.set(target, { notes, ...signature });
        tx.update(ref, { notes: FieldValue.delete(), ...signature });
      });
    } catch (error) { failed++; console.error(`${ref.path}: ${error.message}`); }
    if (++done % 200 === 0) console.log(`${done} of ${pending.length}…`);
  }
}));
console.log(`Done: ${done - failed} moved, ${failed} failed.${failed ? ' Run again to retry.' : ''}`);
process.exit(failed ? 1 : 0);
