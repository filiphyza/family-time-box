// Re-encodes a photo for an AI provider: caps its long edge and converts formats the provider
// does not accept. Outside a browser (tests, SSR) the image passes through unchanged.

import { loadOnDemand } from '../utils/lazyLoad';
import type { QuarterTurns } from '../types';

export interface PreparedImage {
  mimeType: string;
  data: string;
  /** Pixel size, when it could be read (browser only). */
  width?: number;
  height?: number;
}

export const prepareImage = async (
  image: { mimeType: string; data: string },
  { maxEdge, acceptedTypes, providerName }: { maxEdge: number; acceptedTypes: readonly string[]; providerName: string },
): Promise<PreparedImage> => {
  const supported = acceptedTypes.includes(image.mimeType);
  const unsupported = () => new Error(`${providerName} accepts ${acceptedTypes.map(type => type.replace('image/', '').toUpperCase()).join(', ')} photos only.`);
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    if (!supported) throw unsupported();
    return image;
  }
  const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType })); }
  catch {
    if (!supported) throw unsupported();
    return image;
  }
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    if (supported && scale === 1) return { ...image, width, height };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    return { mimeType: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1), width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
};

// Only a restoration needs it, so it is not part of the first download.
const loadMeasure = loadOnDemand(() => import('../utils/monochrome'));
/** Whether the photo is black and white, however yellowed. False when it is in color or unclear. */
export const looksMonochrome = async (image: { mimeType: string; data: string }): Promise<boolean> =>
  (await loadMeasure()).looksMonochrome(image);

// Loaded before anything is turned: without it camera data would be lost for good, and nobody would notice.
const loadWriter = loadOnDemand(() => import('../utils/writeMetadata'));
const bytesOf = (base64: string) => Uint8Array.from(atob(base64), char => char.charCodeAt(0));
const base64Of = (bytes: Uint8Array) => {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 32_768) binary += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(binary);
};

/** Turns a picture clockwise by whole quarter turns. A PNG stays exact, anything else becomes a high-quality JPEG. The metadata stay, as far as they can be read. */
export const rotateImage = async (
  image: { mimeType: string; data: string },
  quarterTurns: QuarterTurns,
): Promise<{ mimeType: string; data: string }> => {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('Rotating a photo needs a browser.');
  }
  const { carryMetadata } = await loadWriter();
  const bytes = bytesOf(image.data);
  const bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType }));
  try {
    const sideways = quarterTurns % 2 === 1;
    const canvas = document.createElement('canvas');
    canvas.width = sideways ? bitmap.height : bitmap.width;
    canvas.height = sideways ? bitmap.width : bitmap.height;
    const context = canvas.getContext('2d')!;
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate((quarterTurns * Math.PI) / 2);
    context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    const mimeType = image.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
    const dataUrl = canvas.toDataURL(mimeType, 0.95);
    if (!dataUrl.startsWith(`data:${mimeType}`)) throw new Error('The picture is too large to rotate here.');
    const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
    try {
      const turned = bytesOf(data), written = carryMetadata(bytes, turned, { width: canvas.width, height: canvas.height });
      return { mimeType, data: written === turned ? data : base64Of(written) };
    } catch { return { mimeType, data }; } // no memory for another copy
  } finally {
    bitmap.close();
  }
};
