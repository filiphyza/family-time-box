import path from 'node:path';
import { randomUUID } from 'node:crypto';
import UTIF from 'utif2';
import jpeg from 'jpeg-js';
import type { DocumentPage } from '../../types';
import { orientOnWhite } from '../../utils/imageUploadCore';
import type { ArchiveImage, ArchiveUploader } from './archive';
import { prepareUploadPages, type PreparedFile } from './upload';

/** Pages of a document from local files, as the app's "Add document" stores them. */

const THUMBNAIL_SIDE = 640; // As in the app (utils/thumbnails.ts).

export interface PreparedPage extends Pick<PreparedFile, 'bytes' | 'contentType' | 'fileName'> {
  aspect: number;
  /** Missing when Node cannot decode the format: the page then uses its scan as the preview. */
  thumbnail?: Buffer;
}

interface Pixels { width: number; height: number; rgba: Uint8Array }

/** Averages the source pixels under each target pixel. */
export const shrink = ({ width, height, rgba }: Pixels, side = THUMBNAIL_SIDE): Pixels => {
  const scale = Math.min(1, side / Math.max(width, height));
  if (scale === 1) return { width, height, rgba };
  const outWidth = Math.max(1, Math.round(width * scale)), outHeight = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(outWidth * outHeight * 4);
  for (let y = 0; y < outHeight; y++) {
    const top = Math.floor(y * height / outHeight), bottom = Math.max(top + 1, Math.floor((y + 1) * height / outHeight));
    for (let x = 0; x < outWidth; x++) {
      const left = Math.floor(x * width / outWidth), right = Math.max(left + 1, Math.floor((x + 1) * width / outWidth));
      let r = 0, g = 0, b = 0;
      for (let sy = top; sy < bottom; sy++) for (let sx = left, at = (sy * width + left) * 4; sx < right; sx++, at += 4) { r += rgba[at]; g += rgba[at + 1]; b += rgba[at + 2]; }
      const count = (bottom - top) * (right - left);
      out.set([r / count, g / count, b / count, 255], (y * outWidth + x) * 4);
    }
  }
  return { width: outWidth, height: outHeight, rgba: out };
};

/** Browsers show a JPEG turned as its EXIF says, so the preview and the shape have to follow it. */
const exifOrientation = (exif?: Uint8Array): number => {
  if (!exif) return 1;
  try {
    const start = exif.findIndex((value, at) => (value === 0x49 && exif[at + 1] === 0x49) || (value === 0x4d && exif[at + 1] === 0x4d));
    if (start < 0) return 1;
    const tag = Number((UTIF.decode(exif.slice(start).buffer as ArrayBuffer) as any[])[0]?.t274?.[0]);
    return tag >= 1 && tag <= 8 ? tag : 1;
  } catch { return 1; }
};

/** Width and height of the formats Node has no decoder for here. */
export const imageSize = (bytes: Buffer, contentType: string): { width: number; height: number } | undefined => {
  try {
    if (contentType === 'image/png') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (contentType === 'image/gif') return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    if (contentType === 'image/bmp') return { width: Math.abs(bytes.readInt32LE(18)), height: Math.abs(bytes.readInt32LE(22)) };
    if (contentType === 'image/webp') {
      const kind = bytes.toString('latin1', 12, 16);
      if (kind === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      if (kind === 'VP8L') { const bits = bytes.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: (bits >>> 14 & 0x3fff) + 1 }; }
      if (kind === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
    if (contentType === 'image/avif') {
      const at = bytes.indexOf('ispe', 0, 'latin1');
      if (at > 0) return { width: bytes.readUInt32BE(at + 8), height: bytes.readUInt32BE(at + 12) };
    }
  } catch { /* Cut off: reported as unreadable. */ }
  return undefined;
};

/** A JPEG made to fit `side`, upright; throws when it cannot be decoded. */
const smallerJpeg = (bytes: Buffer, side: number, quality: number) => {
  const decoded = jpeg.decode(bytes, { useTArray: true, maxResolutionInMP: 400, maxMemoryUsageInMB: 4096 }) as ReturnType<typeof jpeg.decode> & { exifBuffer?: Uint8Array };
  const small = shrink({ width: decoded.width, height: decoded.height, rgba: decoded.data as Uint8Array }, side);
  const { width, height, rgba } = orientOnWhite({ ...small, orientation: exifOrientation(decoded.exifBuffer) });
  return { width, height, bytes: jpeg.encode({ width, height, data: rgba }, quality).data };
};

/** A page too large to send, made small enough to send but still large enough to read. */
export const readableCopy = (image: ArchiveImage): ArchiveImage | undefined => {
  if (image.mimeType !== 'image/jpeg') return undefined;
  try { return { mimeType: 'image/jpeg', data: smallerJpeg(image.data, 2000, 85).bytes }; } catch { return undefined; }
};

const toPage = (file: PreparedFile): PreparedPage => {
  const { bytes, contentType, fileName } = file;
  const unreadable = () => new Error('Could not read this image. The file may be damaged.');
  let size: { width: number; height: number } | undefined, thumbnail: Buffer | undefined;
  if (contentType === 'image/jpeg') {
    let preview: ReturnType<typeof smallerJpeg>;
    try { preview = smallerJpeg(bytes, THUMBNAIL_SIDE, 80); } catch { throw unreadable(); }
    size = preview;
    thumbnail = preview.bytes;
  } else size = imageSize(bytes, contentType);
  if (!size?.width || !size.height) throw unreadable();
  return { bytes, contentType, fileName, thumbnail, aspect: Math.round(size.width / size.height * 1000) / 1000 };
};

/** Reads every file before anything is stored, so an unreadable one leaves no half-made document. */
export const prepareDocumentPages = async (paths: string[]): Promise<PreparedPage[]> => {
  const pages: PreparedPage[] = [], problems: string[] = [];
  for (const file of paths) {
    try {
      if (!path.isAbsolute(file)) throw new Error('Give an absolute path.');
      for (const page of await prepareUploadPages(file)) pages.push(toPage(page));
    } catch (error) { problems.push(`${file}: ${(error as Error).message}`); }
  }
  if (problems.length) throw new Error(`Nothing was saved. ${problems.join(' ')}`);
  return pages;
};

/** Stores the images under names of their own, as the app does; the pages still have to be put in a document. */
export const storeDocumentPages = async (uploader: ArchiveUploader, documentId: string, pages: PreparedPage[]): Promise<DocumentPage[]> => {
  const stored: DocumentPage[] = [];
  for (const { bytes, contentType, fileName, aspect, thumbnail } of pages) {
    const id = randomUUID();
    const originalUrl = await uploader.uploadImage(`documents/${documentId}/${id}_original_${randomUUID()}`, bytes, contentType);
    const thumbnailUrl = thumbnail ? await uploader.uploadImage(`documents/${documentId}/${id}_thumbnail_${randomUUID()}`, thumbnail, 'image/jpeg') : originalUrl;
    stored.push({ id, fileName, aspect, originalUrl, thumbnailUrl });
  }
  return stored;
};
