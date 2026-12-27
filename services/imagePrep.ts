// Re-encodes a photo for an AI provider: caps its long edge and converts formats the provider
// does not accept. Outside a browser (tests, SSR) the image passes through unchanged.

import { isMonochrome } from '../utils/monochrome';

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

/** Whether the photo is black and white, however yellowed. False when it is in color, unclear or cannot be read here. */
export const looksMonochrome = async (image: { mimeType: string; data: string }): Promise<boolean> => {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return false;
  let bitmap: ImageBitmap | undefined;
  try {
    const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
    bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType }));
    // In two steps, since one big step skips pixels in some browsers and keeps the grain.
    const shrink = (source: ImageBitmap | HTMLCanvasElement, edge: number) => {
      const scale = Math.min(1, edge / Math.max(source.width, source.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      return { canvas, context };
    };
    const { canvas, context } = shrink(shrink(bitmap, 384).canvas, 96);
    return isMonochrome(context.getImageData(0, 0, canvas.width, canvas.height));
  } catch { return false; } // Only a help for the model; the restoration goes on without it.
  finally { bitmap?.close(); }
};

// Turns a photo clockwise by whole quarter turns on a canvas, before any AI sees it: exact,
// lossless in geometry, and not something to leave to an image model.
export const rotateImage = async (
  image: { mimeType: string; data: string },
  quarterTurns: 0 | 1 | 2 | 3,
): Promise<{ mimeType: string; data: string }> => {
  if (!quarterTurns) return image;
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('Rotating a photo needs a browser.');
  }
  const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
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
    return { mimeType, data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
  } finally {
    bitmap.close();
  }
};
