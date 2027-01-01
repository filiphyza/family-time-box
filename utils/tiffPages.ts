import { tiffCommentDate } from './photoCommentDates';
import { toWebColours } from './scanColours';

// The other half of imageUploadCore.ts. Apart from it, as the app loads this only for a TIFF.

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
  toWebColours(rgba, firstPage.t34675);
  const orientationTag = Array.isArray(firstPage.t274) ? Number(firstPage.t274[0]) : 1;
  const orientation = orientationTag >= 1 && orientationTag <= 8 ? orientationTag : 1;
  return { width, height, rgba, orientation, dateOfPhoto: tiffCommentDate(firstPage) };
};
