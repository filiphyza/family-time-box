import { tiffCommentDate } from './photoCommentDates';

/**
 * The environment-free half of a photo upload, shared by the app (browser, canvas) and the
 * MCP connector (Node): recognising a TIFF, decoding its first page, the orientation transform
 * and the stored file name. Keeping one implementation keeps both uploads identical.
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

/** The utif2 functions used here (the module is passed in so the browser can load it lazily). */
export interface TiffDecoder {
  decode(buffer: ArrayBuffer): Array<Record<string, any>>;
  decodeImage(buffer: ArrayBuffer, page: Record<string, any>): void;
  toRGBA8(page: Record<string, any>): Uint8Array;
}

export interface DecodedTiff {
  width: number;
  height: number;
  rgba: Uint8Array;
  /** TIFF orientation 1–8 (1 when missing or invalid). */
  orientation: number;
  dateOfPhoto?: string;
}

const readableTiffPages = (UTIF: TiffDecoder, buffer: ArrayBuffer) => {
  const pages = UTIF.decode(buffer).filter(page => Array.isArray(page.t256) && Array.isArray(page.t257) &&
    Number(page.t256[0]) > 0 && Number(page.t257[0]) > 0);
  if (!pages.length) throw new Error('This TIFF has no readable image page.');
  return pages;
};

/** Decodes the first readable page of a TIFF; later pages are ignored, as in the app's photo upload. */
export const decodeFirstTiffPage = (UTIF: TiffDecoder, buffer: ArrayBuffer): DecodedTiff =>
  decodeTiffPage(UTIF, buffer, readableTiffPages(UTIF, buffer)[0]);

/** Every page of a TIFF, decoded one at a time; embedded previews (reduced-size copies) are not pages. */
export function* decodeTiffPages(UTIF: TiffDecoder, buffer: ArrayBuffer): Generator<DecodedTiff> {
  const pages = readableTiffPages(UTIF, buffer);
  const full = pages.filter(page => !(Array.isArray(page.t254) && Number(page.t254[0]) & 1));
  for (const page of full.length ? full : pages.slice(0, 1)) yield decodeTiffPage(UTIF, buffer, page);
}

const decodeTiffPage = (UTIF: TiffDecoder, buffer: ArrayBuffer, firstPage: Record<string, any>): DecodedTiff => {
  UTIF.decodeImage(buffer, firstPage);
  const { width, height } = firstPage;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error('This TIFF has invalid image dimensions.');
  }
  const rgba = UTIF.toRGBA8(firstPage);
  if (rgba.length !== width * height * 4) throw new Error('Could not decode this TIFF image.');
  const orientationTag = Array.isArray(firstPage.t274) ? Number(firstPage.t274[0]) : 1;
  const orientation = orientationTag >= 1 && orientationTag <= 8 ? orientationTag : 1;
  return { width, height, rgba, orientation, dateOfPhoto: tiffCommentDate(firstPage) };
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
