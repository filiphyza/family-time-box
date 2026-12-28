import { ALIGNMENT_EDGE, type GrayImage } from '../utils/imageAlignment';

/** A picture on white, scaled down to the size that pictures are compared at. */
export const pixelsOf = (bitmap: ImageBitmap): ImageData => {
  const scale = Math.min(1, ALIGNMENT_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
};

export const gray = ({ width, height, data }: ImageData): GrayImage => ({ width, height, data: Float32Array.from({ length: width * height }, (_, index) =>
  0.299 * data[index * 4] + 0.587 * data[index * 4 + 1] + 0.114 * data[index * 4 + 2]) });
