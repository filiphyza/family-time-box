// Scales a photo down to screen size off the main thread, so slow devices (TV browsers)
// decode and cross-fade a few megapixels instead of a full-resolution scan.
interface Request { id: number; src: string; maxWidth: number; maxHeight: number }

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, src, maxWidth, maxHeight } = event.data;
  try {
    const blob = await (await fetch(src)).blob();
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(maxWidth / bitmap.width, maxHeight / bitmap.height);
    // Already screen-sized: show the original as it is.
    if (scale >= 0.85) { bitmap.close(); self.postMessage({ id, keep: true }); return; }
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
    self.postMessage({ id, blob: out, width, height });
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
