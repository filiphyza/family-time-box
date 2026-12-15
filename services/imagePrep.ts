// Re-encodes a photo for an AI provider: caps its long edge and converts formats the provider
// does not accept. Outside a browser (tests, SSR) the image passes through unchanged.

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
