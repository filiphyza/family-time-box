import { open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import UTIF from 'utif2';
import jpeg from 'jpeg-js';
import { convertedTiffName, orientOnWhite, UNSUPPORTED_TIFF, uploadKind } from '../../utils/imageUploadCore';
import type { FileDetails } from '../../types';
import { isBrokenOff } from '../../utils/brokenScan';
import { newPhotoFrom, toFileDetails } from '../../utils/fileDetails';
import { readFileMetadata } from '../../utils/fileMetadata';
import { decodeFirstTiffPage, decodeTiffPages, type DecodedTiff } from '../../utils/tiffPages';

/**
 * Prepares the picture of a local file the way the app's Upload button does (utils/imageUpload.ts): ordinary images are
 * stored unchanged; a TIFF becomes a full-size JPEG (quality 95) of its first page, upright and on
 * white, named *.jpg. What the file of a photo says about itself is read by the app's own functions.
 */

/** Storage rules accept images below 60 MB. */
export const MAX_UPLOAD_BYTES = 60 * 1024 * 1024 - 1;

export interface PreparedFile {
  bytes: Buffer;
  contentType: string;
  fileName: string;
  dateOfPhoto?: string;
  converted: boolean;
  brokenOff?: boolean; // only known for the TIFF of a photo; the app looks at other files in the background
  details?: FileDetails; // of a photo, unless they could not be read
}

/** Image types a browser shows, recognised by signature (the app accepts image/*). */
export const imageType = (head: Uint8Array): string | undefined => {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 2) === 'BM') return 'image/bmp';
  if (ascii(4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 12))) return 'image/avif';
  return undefined;
};

const convertTiffPage = (decoded: DecodedTiff, fileName: string): PreparedFile => {
  const upright = orientOnWhite(decoded);
  const bytes = jpeg.encode({ data: Buffer.from(upright.rgba.buffer, upright.rgba.byteOffset, upright.rgba.byteLength), width: upright.width, height: upright.height }, 95).data;
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error('The converted JPEG is larger than the archive\'s 60 MB limit.');
  return { bytes, contentType: 'image/jpeg', fileName: convertedTiffName(fileName), dateOfPhoto: decoded.dateOfPhoto, converted: true };
};

/** A photo: of a TIFF, only its first page. */
export const prepareUploadFile = async (filePath: string): Promise<PreparedFile> => {
  const [prepared] = await prepareFile(filePath, false);
  try { return { ...prepared, details: { ...toFileDetails(readFileMetadata(await readFile(filePath)), path.basename(filePath)), path: filePath } }; }
  catch (error) { // as in the app, the picture is worth more than its texts
    console.error(`Could not read the details of a file: ${(error as Error).message}`);
    return prepared;
  }
};

/** The record of a new photo as the app's upload makes it (App.tsx handleUpload). `automatic`: the app's setting for suggestions, which only its own device knows. */
export const newPhotoRecord = (id: string, originalUrl: string, { fileName, dateOfPhoto, details, brokenOff }: PreparedFile, automatic: boolean) => ({
  id, originalUrl, fileName, uploadDate: Date.now(),
  description: '', people: [], tags: [], faceTags: [], dateOfPhoto: dateOfPhoto || '', isRestoring: false,
  ...(automatic ? { autoSuggestions: { faces: true, metadata: true } } : {}), ...(details ? newPhotoFrom(id, details, automatic) : {}), ...(brokenOff ? { needsRescan: true } : {}),
});

/** Pages of a document: every page of a TIFF, any other image is one page. */
export const prepareUploadPages = (filePath: string): Promise<PreparedFile[]> => prepareFile(filePath, true);

const prepareFile = async (filePath: string, allPages: boolean): Promise<PreparedFile[]> => {
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error('Not a file.');
  const handle = await open(filePath, 'r');
  const head = new Uint8Array(16);
  try { await handle.read(head, 0, 16, 0); } finally { await handle.close(); }
  const fileName = path.basename(filePath);
  const kind = uploadKind(head, fileName);
  if (kind === 'unsupportedTiff' || (kind === 'tiff' && info.size < 8)) throw new Error(UNSUPPORTED_TIFF);
  if (kind === 'image') {
    const contentType = imageType(head);
    if (!contentType) throw new Error('Not an image the app can show (JPEG, PNG, GIF, WebP, BMP, AVIF or TIFF).');
    if (info.size > MAX_UPLOAD_BYTES) throw new Error('The image is larger than the archive\'s 60 MB limit.');
    return [{ bytes: await readFile(filePath), contentType, fileName, converted: false }];
  }
  const file = await readFile(filePath);
  const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  if (!allPages) {
    const page = decodeFirstTiffPage(UTIF as any, buffer); // looked at before it is a JPEG, which has no exact colours
    return [{ ...convertTiffPage(page, fileName), brokenOff: isBrokenOff(page) }];
  }
  const pages: PreparedFile[] = [];
  for (const decoded of decodeTiffPages(UTIF as any, buffer)) pages.push(convertTiffPage(decoded, fileName));
  return pages;
};
