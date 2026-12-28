#!/usr/bin/env node
// Measures the search for duplicates on real pictures: how many known pairs it would show, and how many pairs altogether.
// Prints numbers only. The pairs themselves, with photo ids, go to --out; keep that file outside the repository.
//
//   node scripts/check-duplicates.mjs --previews <folder of <id>.jpg> --reference <reference.json> [--out <pairs.json>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import jpeg from 'jpeg-js';

const load = code => import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

async function work({ code, folder }) {
  const { ALIGNMENT_EDGE, makeCopy, matchScans, resample } = await load(code);
  const read = id => {
    const bytes = fs.readFileSync(path.join(folder, `${id}.jpg`));
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error(`${id}.jpg is no JPEG.`);
    const { width, height, data } = jpeg.decode(bytes, { useTArray: true });
    const gray = Float32Array.from({ length: width * height }, (_, at) => 0.299 * data[at * 4] + 0.587 * data[at * 4 + 1] + 0.114 * data[at * 4 + 2]);
    // The app works on copies of this size as well.
    const scale = Math.min(1, ALIGNMENT_EDGE / Math.max(width, height));
    return resample({ width, height, data: gray }, Math.round(width * scale), Math.round(height * scale));
  };
  parentPort.on('message', ({ index, item }) => {
    try { parentPort.postMessage({ index, result: typeof item === 'string' ? makeCopy(read(item)) : matchScans(read(item.first), read(item.second), item.turns) }); }
    catch (error) { parentPort.postMessage({ error: error.message }); }
  });
}

async function check() {
  const args = process.argv.slice(2), option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const folder = option('--previews'), referenceFile = option('--reference'), out = option('--out');
  if (!folder || !fs.existsSync(folder) || !referenceFile || !fs.existsSync(referenceFile)) {
    console.error('Pass --previews <folder of <id>.jpg> and --reference <reference.json>.');
    process.exit(1);
  }
  const { build } = await import('esbuild');
  const { outputFiles: [{ text: code }] } = await build({ bundle: true, write: false, platform: 'node', format: 'esm', stdin: {
    contents: "export * from './utils/duplicateSearch'; export { ALIGNMENT_EDGE, resample } from './utils/imageAlignment';", resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  } });
  const { SHOWN_FROM, createShortlist } = await load(code);
  const threads = Array.from({ length: Math.min(8, os.availableParallelism()) }, () => new Worker(fileURLToPath(import.meta.url), { workerData: { code, folder } }));
  /** Lets the threads share a list; the results come in its order. */
  const share = items => new Promise((resolve, reject) => {
    const results = Array(items.length);
    let next = 0, open = items.length;
    if (!open) resolve(results);
    for (const thread of threads) {
      const give = () => { if (next < items.length) thread.postMessage({ index: next, item: items[next++] }); };
      thread.removeAllListeners();
      thread.on('error', reject);
      thread.on('message', ({ index, result, error }) => {
        if (error) { reject(new Error(error)); return; }
        results[index] = result;
        if (--open) give(); else resolve(results);
      });
      give();
    }
  });
  let since = performance.now();
  const seconds = () => { const passed = (performance.now() - since) / 1000; since = performance.now(); return `${passed.toFixed(1)} s`; };
  const key = (one, other) => [one, other].sort().join(' ');

  const ids = fs.readdirSync(folder).filter(name => name.endsWith('.jpg')).map(name => name.slice(0, -4));
  const copies = await share(ids);
  console.log(`${ids.length} small copies: ${seconds()} with ${threads.length} threads`);
  const shortlist = createShortlist();
  ids.forEach((id, index) => shortlist.set(id, copies[index]));
  const pairs = new Map();
  for (const first of ids) for (const { id: second, turns } of shortlist.nearest(first)) {
    if (!pairs.has(key(first, second))) pairs.set(key(first, second), { first, second, turns });
  }
  const groups = JSON.parse(fs.readFileSync(referenceFile, 'utf8')).duplicateGroups, present = new Set(ids);
  const missing = new Set(groups.flat().filter(id => !present.has(id))).size;
  if (missing) console.log(`${missing} photos of the reference have no preview; their pairs are left out`);
  const known = groups.map(group => group.filter(id => present.has(id))).flatMap(group => group.flatMap((one, at) => group.slice(at + 1).map(other => key(one, other))));
  console.log(`Shortlist: ${pairs.size} pairs, ${known.filter(pair => pairs.has(pair)).length} of ${known.length} known ones: ${seconds()} with 1 thread`);
  const list = [...pairs.values()], matches = await share(list);
  const shown = list.map((pair, index) => ({ ...pair, match: matches[index] })).filter(({ match }) => match && match.similarity >= SHOWN_FROM)
    .sort((a, b) => b.match.similarity - a.match.similarity);
  const shownKeys = new Set(shown.map(({ first, second }) => key(first, second)));
  console.log(`Lined up: ${seconds()} with ${threads.length} threads`);
  console.log(`Shown: ${shown.length} pairs, ${known.filter(pair => shownKeys.has(pair)).length} of ${known.length} known ones`);
  if (out) fs.writeFileSync(out, JSON.stringify(shown, null, 1));
}

if (isMainThread) await check().then(() => process.exit(0), error => { console.error(error.message); process.exit(1); });
else await work(workerData);
