// Measures which part of a scan a restored picture shows and takes back any stretching. Off the main
// thread: comparing the pictures takes up to a second or so on a computer, longer on a phone.
import type { RestoredFrame } from '../types';
import { alignImages } from '../utils/imageAlignment';
import { gray, pixelsOf } from './grayImage';

interface Encoded { mimeType: string; data: string }
export interface FitRequest { scan: Encoded; restored: Encoded }
/** `image` only when the restored picture had to be changed. */
export interface FitResult { matched: boolean; frame?: RestoredFrame; image?: Blob }

// Less than this is neither visible nor measured reliably; the picture then keeps its own bytes.
const EVEN = 0.01;

const decode = ({ mimeType, data }: Encoded) =>
  createImageBitmap(new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: mimeType }));

const fit = async ({ scan, restored }: FitRequest): Promise<FitResult> => {
  const [before, after] = await Promise.all([decode(scan), decode(restored)]);
  const part = alignImages(gray(pixelsOf(before)), gray(pixelsOf(after)));
  if (!part) return { matched: false };
  const whole = [part.x, part.y, part.width - 1, part.height - 1].every(value => Math.abs(value) < EVEN);
  const percent = (value: number) => Math.round(value * 10000) / 100;
  const frame = whole ? undefined
    : { x: percent(part.x), y: percent(part.y), width: percent(part.width), height: percent(part.height) };
  const stretch = after.width / after.height / (part.width * before.width / (part.height * before.height));
  if (Math.abs(stretch - 1) < EVEN) return { matched: true, frame };
  // The squeezed side grows, so no detail is lost.
  const canvas = new OffscreenCanvas(Math.round(after.width / Math.min(1, stretch)), Math.round(after.height * Math.max(1, stretch)));
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(after, 0, 0, canvas.width, canvas.height);
  return { matched: true, frame, image: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 }) };
};

self.onmessage = async (event: MessageEvent<FitRequest>) => {
  try { self.postMessage({ result: await fit(event.data) }); }
  catch (error) { self.postMessage({ error: String(error) }); }
};
