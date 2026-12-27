#!/usr/bin/env node
// Begins the change history: writes how every photo, document, person… is now, for everything that has no entry yet.
//
//   node scripts/start-history.mjs --key <service-account.json>            (dry run: counts)
//   node scripts/start-history.mjs --key <service-account.json> --apply    (write)
//
// Run it after the functions that record changes were deployed. Safe to re-run.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/** The trigger that records changes gets the whole tree twice, before and after, and an event has a limit. */
const TREE_LIMIT = 200 * 1024;
const args = process.argv.slice(2), apply = args.includes('--apply');
const keyFile = args.includes('--key') ? args[args.indexOf('--key') + 1] : undefined;
if (!keyFile || !fs.existsSync(keyFile)) {
  console.error('Pass --key <service-account.json> (Firebase console > Project settings > Service accounts > Generate new private key).');
  process.exit(1);
}
const { outputFiles: [{ text }] } = await build({ entryPoints: [fileURLToPath(new URL('../functions/src/history.ts', import.meta.url))], bundle: true, write: false, platform: 'node', format: 'esm', external: ['firebase-admin'] });
const { startHistory } = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
const { initializeApp, cert } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
initializeApp({ credential: cert(JSON.parse(fs.readFileSync(keyFile, 'utf8'))) });
const db = getFirestore();
const { missing, treeBytes } = await startHistory(db, { apply: false });
console.log(`${missing} thing(s) without a history. The family tree takes ${Math.round(treeBytes / 1024)} KB.`);
if (treeBytes > TREE_LIMIT) { console.error(`Nothing written: a tree over ${TREE_LIMIT / 1024} KB may not fit into the event that records its changes.`); process.exit(1); }
if (!apply) console.log('Dry run: nothing written. Add --apply to write.');
else console.log(`Wrote ${(await startHistory(db, { apply: true })).written} first entries.`);
