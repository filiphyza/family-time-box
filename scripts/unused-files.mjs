#!/usr/bin/env node
// Lists the image files that no photo or document uses, which the nightly cleanUpImages would delete. Deletes nothing.
//
//   node scripts/unused-files.mjs --key <service-account.json> --bucket <storage bucket>
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const args = process.argv.slice(2), option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const keyFile = option('--key'), bucketName = option('--bucket');
if (!keyFile || !fs.existsSync(keyFile) || !bucketName) {
  console.error('Pass --key <service-account.json> and --bucket <storageBucket of the Firebase web config>.');
  process.exit(1);
}
const { outputFiles: [{ text }] } = await build({ entryPoints: [fileURLToPath(new URL('../functions/src/images.ts', import.meta.url))], bundle: true, write: false, platform: 'node', format: 'esm', external: ['firebase-admin'] });
const { unusedFiles } = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
const { initializeApp, cert } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const { getStorage } = await import('firebase-admin/storage');
initializeApp({ credential: cert(JSON.parse(fs.readFileSync(keyFile, 'utf8'))), storageBucket: bucketName });
const files = await unusedFiles(getFirestore(), getStorage().bucket());
for (const file of files) console.log(`${String(file.metadata.timeCreated).slice(0, 10)}  ${(Number(file.metadata.size) / 1e6).toFixed(1).padStart(6)} MB  ${file.name}`);
console.log(`${files.length} unused file(s), ${(files.reduce((sum, file) => sum + Number(file.metadata.size), 0) / 1e6).toFixed(1)} MB. Nothing was deleted.`);
