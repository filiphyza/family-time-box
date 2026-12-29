// Reads pictures and compares them, to find scans of the same print. Off the main thread: lining two scans
// up takes about a second, and going through the copies of a whole archive a sixth of one.
import type { GrayCopy, QuarterTurns, ScanMatch } from '../types';
import { isBrokenOff, JPEG_BLACK } from '../utils/brokenScan';
import { createShortlist, makeCopy, matchScans, type Shortlisted } from '../utils/duplicateSearch';
import type { GrayImage } from '../utils/imageAlignment';
import { gray, pixelsOf } from './grayImage';

/** Pictures are given by their addresses. `original`: a large picture that comes up again, by its address and revision. */
export type DuplicateRequest =
  | { type: 'read'; picture: string; original?: string }
  /** `changed`, `gone`: what is different from the copies this worker was given before. */
  | { type: 'nearest'; id: string; changed: [id: string, copy: GrayCopy][]; gone: string[] }
  | { type: 'match'; first: string; second: string; turns?: 0 | QuarterTurns; originals?: [first?: string, second?: string] };
export interface PictureRead { copy: GrayCopy; brokenOff: boolean }

const shortlist = createShortlist();
// A photo is compared with several others in a row.
let last: { key: string; image: GrayImage } | undefined;
// Originals without a preview of their own are many megabytes each. They are kept as they are compared, which takes less than half a megabyte.
const KEPT_ORIGINALS = 100;
const originals = new Map<string, GrayImage>(); // the one used last is at the end

const pixels = async (picture: string): Promise<ImageData> => {
  const response = await fetch(picture);
  if (!response.ok) throw new Error('Could not read the picture.');
  const bitmap = await createImageBitmap(await response.blob());
  try { return pixelsOf(bitmap); } finally { bitmap.close(); }
};

const grayOf = async (picture: string, original?: string): Promise<GrayImage> => {
  const kept = original && originals.get(original), image = kept || gray(await pixels(picture));
  if (original) {
    originals.delete(original);
    originals.set(original, image);
    if (originals.size > KEPT_ORIGINALS) originals.delete(originals.keys().next().value!);
  }
  return image;
};

const answer = async (request: DuplicateRequest): Promise<PictureRead | Shortlisted[] | ScanMatch | null> => {
  if (request.type === 'read') {
    const image = await pixels(request.picture), shades = gray(image);
    // The photos read first are also compared first, so the later ones do not take their place.
    if (request.original && originals.size < KEPT_ORIGINALS) originals.set(request.original, shades);
    return { copy: makeCopy(shades), brokenOff: isBrokenOff({ width: image.width, height: image.height, rgba: image.data }, JPEG_BLACK) };
  }
  if (request.type === 'nearest') {
    for (const [id, copy] of request.changed) shortlist.set(id, copy);
    for (const id of request.gone) shortlist.delete(id);
    return shortlist.nearest(request.id);
  }
  const [first, second] = request.originals ?? [], key = first ?? request.first;
  if (last?.key !== key) last = { key, image: await grayOf(request.first, first) };
  return matchScans(last.image, await grayOf(request.second, second), request.turns);
};

self.onmessage = async (event: MessageEvent<DuplicateRequest>) => {
  try { self.postMessage({ result: await answer(event.data) }); }
  catch (error) { self.postMessage({ error: String(error) }); }
};
