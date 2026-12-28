// Reads pictures and compares them, to find scans of the same print. Off the main thread: lining two scans
// up takes about a second, and going through the copies of a whole archive a sixth of one.
import type { GrayCopy, QuarterTurns, ScanMatch } from '../types';
import { isBrokenOff, JPEG_BLACK } from '../utils/brokenScan';
import { createShortlist, makeCopy, matchScans, type Shortlisted } from '../utils/duplicateSearch';
import type { GrayImage } from '../utils/imageAlignment';
import { gray, pixelsOf } from './grayImage';

/** Pictures are given by their addresses. */
export type DuplicateRequest =
  | { type: 'read'; picture: string }
  /** `changed`, `gone`: what is different from the copies this worker was given before. */
  | { type: 'nearest'; id: string; changed: [id: string, copy: GrayCopy][]; gone: string[] }
  | { type: 'match'; first: string; second: string; turns?: 0 | QuarterTurns };
export interface PictureRead { copy: GrayCopy; brokenOff: boolean }

const shortlist = createShortlist();
// A photo is compared with several others in a row.
let last: { picture: string; image: GrayImage } | undefined;

const pixels = async (picture: string): Promise<ImageData> => {
  const response = await fetch(picture);
  if (!response.ok) throw new Error('Could not read the picture.');
  const bitmap = await createImageBitmap(await response.blob());
  try { return pixelsOf(bitmap); } finally { bitmap.close(); }
};

const answer = async (request: DuplicateRequest): Promise<PictureRead | Shortlisted[] | ScanMatch | null> => {
  if (request.type === 'read') {
    const image = await pixels(request.picture);
    return { copy: makeCopy(gray(image)), brokenOff: isBrokenOff({ width: image.width, height: image.height, rgba: image.data }, JPEG_BLACK) };
  }
  if (request.type === 'nearest') {
    for (const [id, copy] of request.changed) shortlist.set(id, copy);
    for (const id of request.gone) shortlist.delete(id);
    return shortlist.nearest(request.id);
  }
  if (last?.picture !== request.first) last = { picture: request.first, image: gray(await pixels(request.first)) };
  return matchScans(last.image, gray(await pixels(request.second)), request.turns);
};

self.onmessage = async (event: MessageEvent<DuplicateRequest>) => {
  try { self.postMessage({ result: await answer(event.data) }); }
  catch (error) { self.postMessage({ error: String(error) }); }
};
