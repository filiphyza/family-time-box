import type { DecodedTiff } from './tiffPages';

/**
 * The environment-free half of a photo upload, shared by the app (browser, canvas) and the
 * MCP connector (Node): recognising a TIFF, the orientation transform and the stored file name;
 * tiffPages.ts decodes it. Keeping one implementation keeps both uploads identical.
 */

export type UploadKind = 'image' | 'tiff' | 'unsupportedTiff';

/** Signature first; the name and MIME type only mark a file that claims to be a TIFF. */
export const uploadKind = (signature: Uint8Array, fileName: string, mimeType = ''): UploadKind => {
  const tiffHeader = (signature[0] === 0x49 && signature[1] === 0x49 &&
      (signature[2] === 42 || signature[2] === 43) && signature[3] === 0) ||
    (signature[0] === 0x4d && signature[1] === 0x4d && signature[2] === 0 &&
      (signature[3] === 42 || signature[3] === 43));
  const claimsTiff = tiffHeader || /\.tiff?$/i.test(fileName) || /^(image\/(x-)?tiff|application\/tiff)$/i.test(mimeType);
  if (!claimsTiff) return 'image';
  // Classic TIFF only (BigTIFF, 43, is not decoded).
  if (!tiffHeader || (signature[0] === 0x49 ? signature[2] : signature[3]) !== 42) return 'unsupportedTiff';
  return 'tiff';
};

export const UNSUPPORTED_TIFF = 'This TIFF format is unsupported or the file is damaged.';

/** "scan.tif" → "scan.jpg", as converted TIFFs are stored. */
export const convertedTiffName = (fileName: string) => {
  const stem = /\.tiff?$/i.test(fileName) ? fileName.replace(/\.tiff?$/i, '') : fileName.replace(/\.[^.]+$/, '');
  return `${stem || 'scan'}.jpg`;
};

/** Canvas setTransform(a, b, c, d, e, f) that draws the stored pixels upright. */
export const ORIENTATION_TRANSFORMS = (width: number, height: number): Record<number, [number, number, number, number, number, number]> => ({
  1: [1, 0, 0, 1, 0, 0],
  2: [-1, 0, 0, 1, width, 0],
  3: [-1, 0, 0, -1, width, height],
  4: [1, 0, 0, -1, 0, height],
  5: [0, 1, 1, 0, 0, 0],
  6: [0, 1, -1, 0, height, 0],
  7: [0, -1, -1, 0, height, width],
  8: [0, -1, 1, 0, 0, width],
});

/**
 * The same result without a canvas: upright pixels composited onto white (JPEG has no alpha),
 * as RGBA with alpha 255. Pixel (x, y) moves to (a·x + c·y + e, b·x + d·y + f), using pixel
 * centres so the mirrored edges land on the last row/column.
 */
export const orientOnWhite = ({ width, height, rgba, orientation }: Pick<DecodedTiff, 'width' | 'height' | 'rgba' | 'orientation'>) => {
  const outWidth = orientation >= 5 ? height : width;
  const outHeight = orientation >= 5 ? width : height;
  const [a, b, c, d, e, f] = ORIENTATION_TRANSFORMS(width, height)[orientation];
  const out = new Uint8Array(outWidth * outHeight * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cx = x + 0.5, cy = y + 0.5;
      const tx = Math.floor(a * cx + c * cy + e), ty = Math.floor(b * cx + d * cy + f);
      const from = (y * width + x) * 4, to = (ty * outWidth + tx) * 4;
      const alpha = rgba[from + 3] / 255;
      out[to] = Math.round(rgba[from] * alpha + 255 * (1 - alpha));
      out[to + 1] = Math.round(rgba[from + 1] * alpha + 255 * (1 - alpha));
      out[to + 2] = Math.round(rgba[from + 2] * alpha + 255 * (1 - alpha));
      out[to + 3] = 255;
    }
  }
  return { width: outWidth, height: outHeight, rgba: out };
};
