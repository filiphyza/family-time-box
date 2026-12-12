// Builds the photo-analysis Cloud Function (functions/): the analysis page with the app's workers
// and model files (functions/harness), and the function code with the app's shared logic (functions/lib).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { build as esbuild } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const functions = path.join(root, 'functions');
const harness = path.join(functions, 'harness');

await viteBuild({ configFile: path.join(root, 'vite.analysis.config.ts'), logLevel: 'warn' });
// Only what the face and scene workers load at run time.
const assets = [
  ['face-recognition', ['face_detection_yunet_2023mar.onnx', 'face_recognition_sface_2021dec.onnx', 'wasm']],
  ['scene-embedding', ['mobilenet_v3_small.tflite']],
  ['face-detection', ['wasm']],
];
for (const [folder, names] of assets) {
  for (const name of names) {
    const from = path.join(root, 'public', folder, name);
    try { await fs.access(from); }
    catch { throw new Error(`Missing ${path.relative(root, from)}. Run npm install (it prepares the model files) and build again.`); }
    await fs.cp(from, path.join(harness, folder, name), { recursive: true });
  }
}

await fs.rm(path.join(functions, 'lib'), { recursive: true, force: true });
await esbuild({
  entryPoints: [path.join(functions, 'src', 'index.ts')],
  outfile: path.join(functions, 'lib', 'index.js'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
  external: ['firebase-admin', 'firebase-functions', 'puppeteer-core', '@sparticuz/chromium'],
  // The connector bundles Express and the MCP SDK, which are CommonJS and call require().
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'warning',
});
console.log('Functions built in functions/ (lib and harness): photo analysis and the connector.');
