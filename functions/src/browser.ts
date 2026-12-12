// Runs the analysis page (functions/harness, built from analysis/) in headless Chromium.
// The page and the photo are served from a private loopback server, so the app's module
// workers and model files load exactly as they do in the browser.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import puppeteer, { type Browser } from 'puppeteer-core';
import type { RecognitionFace } from '../../services/faceRecognition';
import type { SceneDescriptor } from '../../types';

const HARNESS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../harness');
const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
  '.json': 'application/json', '.onnx': 'application/octet-stream', '.tflite': 'application/octet-stream', '.txt': 'text/plain',
};

export interface AnalysisResult { faces?: RecognitionFace[]; descriptor?: SceneDescriptor }

const photos = new Map<string, { bytes: Buffer; type: string }>();
let server: Promise<number> | undefined;
const startServer = () => server ||= new Promise<number>((resolve, reject) => {
  const instance = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      if (url.pathname.startsWith('/photo/')) {
        const photo = photos.get(url.pathname.slice('/photo/'.length));
        if (!photo) { response.writeHead(404).end(); return; }
        response.writeHead(200, { 'content-type': photo.type, 'content-length': photo.bytes.length }).end(photo.bytes);
        return;
      }
      const file = path.resolve(HARNESS, `.${url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)}`);
      if (!file.startsWith(HARNESS + path.sep)) { response.writeHead(403).end(); return; }
      const bytes = await fs.readFile(file);
      response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  instance.on('error', reject);
  instance.unref(); // never keeps the process alive on its own
  instance.listen(0, '127.0.0.1', () => resolve((instance.address() as AddressInfo).port));
});

let browser: Promise<Browser> | undefined;
const getBrowser = () => browser ||= (async () => {
  let executablePath = process.env.CHROMIUM_PATH;
  let args = ['--no-sandbox', '--disable-dev-shm-usage'];
  if (!executablePath) {
    // Serverless Chromium build (decompressed to /tmp on first use).
    const chromium = (await import('@sparticuz/chromium')).default;
    executablePath = await chromium.executablePath();
    args = chromium.args;
  }
  const launched = await puppeteer.launch({ executablePath, args, headless: 'shell', protocolTimeout: 240_000 });
  launched.on('disconnected', () => { browser = undefined; });
  return launched;
})().catch(error => { browser = undefined; throw error; });

/** Face signatures and/or the scene fingerprint for one image, computed by the app's own workers. */
export async function analyzeImage(bytes: Buffer, type: string, need: { faces: boolean; scene: boolean }): Promise<AnalysisResult> {
  const port = await startServer();
  const id = randomUUID();
  photos.set(id, { bytes, type });
  const page = await (await getBrowser()).newPage();
  try {
    page.on('console', message => { if (message.type() === 'error') console.warn('analysis page:', message.text()); });
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof window.analyzePhoto === 'function', { timeout: 30_000 });
    return await page.evaluate((source, faces, scene) => window.analyzePhoto!({ source, faces, scene }), `/photo/${id}`, need.faces, need.scene);
  } finally {
    photos.delete(id);
    await page.close().catch(() => {});
  }
}

export async function closeBrowser() {
  const current = browser;
  browser = undefined;
  await (await current?.catch(() => undefined))?.close().catch(() => {});
}

declare global { interface Window { analyzePhoto?: (request: { source: string; faces: boolean; scene: boolean }) => Promise<AnalysisResult> } }
