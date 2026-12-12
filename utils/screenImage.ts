// Screen-sized copies of photos for the slideshow, made in a worker and kept for the last few photos.
// Falls back to the original wherever workers, OffscreenCanvas or cross-origin reads are unavailable.

const KEEP = 6;
const cache = new Map<string, Promise<string>>();
const objectUrls = new Map<string, string>();
let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, (url: string | null) => void>();

const getWorker = () => {
  if (worker !== undefined) return worker;
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') throw new Error('unsupported');
    worker = new Worker(new URL('../workers/screenImage.worker.ts', import.meta.url));
    worker.onmessage = (event: MessageEvent<{ id: number; blob?: Blob; keep?: boolean; error?: string }>) => {
      const { id, blob } = event.data;
      pending.get(id)?.(blob ? URL.createObjectURL(blob) : null);
      pending.delete(id);
    };
    worker.onerror = () => { for (const resolve of pending.values()) resolve(null); pending.clear(); worker = null; };
  } catch {
    worker = null;
  }
  return worker;
};

// The screen in device pixels, in its current orientation (TV browsers usually report 1920 × 1080).
const screenBox = () => {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(window.screen?.width || 0, window.innerWidth) * ratio;
  const height = Math.max(window.screen?.height || 0, window.innerHeight) * ratio;
  return { width: Math.round(Math.min(width, 3840)), height: Math.round(Math.min(height, 3840)) };
};

/** A URL for this photo at about screen size; the original when it is already small or scaling isn't possible. */
export function screenImage(src: string): Promise<string> {
  const known = cache.get(src);
  if (known) { cache.delete(src); cache.set(src, known); return known; } // most recently used last
  const instance = getWorker();
  const { width, height } = screenBox();
  const result = !instance ? Promise.resolve(src) : new Promise<string>(resolve => {
    const id = ++nextId;
    pending.set(id, url => {
      if (url) objectUrls.set(src, url);
      resolve(url || src);
    });
    instance.postMessage({ id, src, maxWidth: width, maxHeight: height });
  });
  cache.set(src, result);
  while (cache.size > KEEP) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
    const url = objectUrls.get(oldest);
    if (url) { objectUrls.delete(oldest); setTimeout(() => URL.revokeObjectURL(url), 2000); }
  }
  return result;
}
