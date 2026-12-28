#!/usr/bin/env node
// Let a site address read the archive's images (bucket CORS). Keeps the addresses that are already allowed.
// Needed when the app moves to another domain: without it photos show, but analysis, restoration and downloads fail.
//
//   node scripts/allow-site-origin.mjs --key <service-account.json> --origin https://rodina.filiphyza.eu [--apply]
//
// Without --apply it only shows what would change.
import fs from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const keyFile = option('key');
const origin = option('origin');
if (!keyFile || !fs.existsSync(keyFile)) { console.error('Pass --key <service-account.json>.'); process.exit(1); }
if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
  console.error('Pass --origin as scheme and host only, for example https://rodina.filiphyza.eu');
  process.exit(1);
}

const serviceAccount = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
initializeApp({ credential: cert(serviceAccount) });
const bucket = getStorage().bucket(option('bucket') || `${serviceAccount.project_id}.firebasestorage.app`);

const [{ cors = [] }] = await bucket.getMetadata();
console.log('Now:', JSON.stringify(cors));
if (cors.some(rule => rule.origin?.includes(origin))) { console.log(`${origin} is already allowed.`); process.exit(0); }
const [first, ...others] = cors.length ? cors : [{ origin: [], method: ['GET', 'HEAD'], responseHeader: ['Content-Type'], maxAgeSeconds: 3600 }];
const next = [{ ...first, origin: [...first.origin, origin] }, ...others];
console.log('New:', JSON.stringify(next));
if (!args.includes('--apply')) { console.log('Dry run only. Add --apply to save.'); process.exit(0); }
await bucket.setCorsConfiguration(next);
console.log('Saved.');
