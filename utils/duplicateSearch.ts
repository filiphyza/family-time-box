// Finds photos that may show the same print, in two steps: a loose shortlist from tiny copies, then lining the two
// scans up. Plain arithmetic on grayscale copies, without any browser API.
import type { GrayCopy, QuarterTurns, RestoredFrame, ScanMatch } from '../types';
import { alignImages, resample, type Alignment, type GrayImage } from './imageAlignment';

/** Raise it when the method changes, so that everything is compared again. */
export const DUPLICATE_VERSION = 1;
/** So many of the most similar photos are lined up with each photo. */
export const SHORTLIST = 3;
export const MIN_COPY_SIMILARITY = 0.7;
/** Pairs below this are not shown to anybody. */
export const SHOWN_FROM = 0.55;
/** Below this nobody can be sure: scans of one print start at 0.57, but different photos reached 0.85. */
export const CERTAIN_FROM = 0.86;

const COPY_EDGE = 64;
const SIDE = 16; // of the pictures the shortlist compares
const CELLS = SIDE * SIDE;
const EVEN = 1; // variance of gray values, 0-255: with less there is nothing to compare
const TURNS = [0, 1, 2, 3] as const;
// Scans of one print differ mostly in how they were cropped, so the whole of one is compared with parts of the other too.
const PARTS = [[0.85, 0.85], [1, 0.85], [0.85, 1]].flatMap(([width, height]) =>
  (width < 1 ? [0, 0.5, 1] : [0]).flatMap(x => (height < 1 ? [0, 0.5, 1] : [0]).map(y => ({ x: x * (1 - width), y: y * (1 - height), width, height }))));
/** What is kept of a photo: its whole picture in 4 turns, then the parts. */
const VIEWS = TURNS.length + PARTS.length;
const LENGTH = VIEWS * CELLS;

const opposite = (turns: 0 | QuarterTurns) => (4 - turns) % 4 as 0 | QuarterTurns;

export const makeCopy = (image: GrayImage): GrayCopy => {
  const scale = Math.min(1, COPY_EDGE / Math.max(image.width, image.height));
  const { width, height, data } = resample(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  return { width, height, data: btoa(String.fromCharCode(...Uint8ClampedArray.from(data))) };
};

/** Clockwise. */
export const turnGray = (image: GrayImage, turns: 0 | QuarterTurns): GrayImage => {
  if (!turns) return image;
  const { width, height } = image, sideways = turns !== 2;
  const turned = { width: sideways ? height : width, height: sideways ? width : height, data: new Float32Array(width * height) };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const column = turns === 1 ? height - 1 - y : turns === 2 ? width - 1 - x : y;
    const row = turns === 1 ? x : turns === 2 ? height - 1 - y : width - 1 - x;
    turned.data[row * turned.width + column] = image.data[y * width + x];
  }
  return turned;
};

/** Averages parts of a copy whose edges may lie between two pixels. */
const partsOf = ({ width, height, data }: GrayCopy) => {
  const bytes = atob(data), sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) for (let x = 0, row = 0; x < width; x++) {
    row += bytes.charCodeAt(y * width + x);
    sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
  }
  /** The sum of everything above and to the left of a point. */
  const before = (x: number, y: number) => {
    const column = Math.min(width - 1, Math.floor(x)), line = Math.min(height - 1, Math.floor(y)), at = line * (width + 1) + column;
    const right = x - column, down = y - line;
    return (sums[at] * (1 - right) + sums[at + 1] * right) * (1 - down) + (sums[at + width + 1] * (1 - right) + sums[at + width + 2] * right) * down;
  };
  return (part: { x: number; y: number; width: number; height: number }): GrayImage => {
    const cellWidth = part.width * width / SIDE, cellHeight = part.height * height / SIDE;
    const corners = Array.from({ length: SIDE + 1 }, (_, row) => Array.from({ length: SIDE + 1 }, (_, column) =>
      before(part.x * width + column * cellWidth, part.y * height + row * cellHeight)));
    return { width: SIDE, height: SIDE, data: Float32Array.from({ length: CELLS }, (_, cell) => {
      const row = Math.floor(cell / SIDE), column = cell % SIDE;
      return (corners[row + 1][column + 1] - corners[row][column + 1] - corners[row + 1][column] + corners[row][column]) / (cellWidth * cellHeight);
    }) };
  };
};

/** Every view as a vector of length 1, so that a product of two is their correlation. Even views stay zero and match nothing. */
const viewsOf = (copy: GrayCopy): Float32Array => {
  const cut = partsOf(copy), whole = cut({ x: 0, y: 0, width: 1, height: 1 }), views = new Float32Array(LENGTH);
  [...TURNS.map(turns => turnGray(whole, turns)), ...PARTS.map(cut)].forEach(({ data }, view) => {
    let mean = 0, spread = 0;
    for (const value of data) mean += value / CELLS;
    for (const value of data) spread += (value - mean) ** 2;
    if (spread / CELLS < EVEN) return;
    const scale = 1 / Math.sqrt(spread);
    for (let cell = 0; cell < CELLS; cell++) views[view * CELLS + cell] = (data[cell] - mean) * scale;
  });
  return views;
};

const product = (one: Float32Array, from: number, other: Float32Array, otherFrom: number): number => {
  let sum = 0;
  for (let cell = 0; cell < CELLS; cell++) sum += one[from + cell] * other[otherFrom + cell];
  return sum;
};

/** The best of all views of two photos, and how the first one has to be turned for it. */
const compareViews = (one: Float32Array, from: number, other: Float32Array, otherFrom: number): { similarity: number; turns: 0 | QuarterTurns } => {
  let similarity = -1, best: 0 | QuarterTurns = 0;
  for (const turns of TURNS) {
    // The other photo's whole picture, turned the other way, with the parts of this one: the same turn seen from there.
    const turned = from + turns * CELLS, otherTurned = otherFrom + opposite(turns) * CELLS;
    let result = product(one, turned, other, otherFrom);
    for (let view = TURNS.length * CELLS; view < LENGTH; view += CELLS) {
      result = Math.max(result, product(one, turned, other, otherFrom + view), product(other, otherTurned, one, from + view));
    }
    if (result > similarity) { similarity = result; best = turns; }
  }
  return { similarity, turns: best };
};

export interface Shortlisted { id: string; similarity: number; turns: 0 | QuarterTurns } // turn the first one so to match

export const createShortlist = () => {
  // One array for all photos, since every photo is compared with every other one.
  let vectors = new Float32Array(64 * LENGTH);
  const ids: string[] = [], places = new Map<string, number>();
  return {
    set(id: string, copy: GrayCopy): void {
      let place = places.get(id);
      if (place === undefined) {
        place = ids.push(id) - 1;
        places.set(id, place);
        if (ids.length * LENGTH > vectors.length) {
          const larger = new Float32Array(vectors.length * 2);
          larger.set(vectors);
          vectors = larger;
        }
      }
      vectors.set(viewsOf(copy), place * LENGTH);
    },
    delete(id: string): void {
      const place = places.get(id);
      if (place === undefined) return;
      // The last one takes the free place.
      const last = ids.pop()!;
      places.delete(id);
      if (last === id) return;
      ids[place] = last;
      places.set(last, place);
      vectors.copyWithin(place * LENGTH, ids.length * LENGTH, (ids.length + 1) * LENGTH);
    },
    /** The most similar photos, best first. */
    nearest(id: string): Shortlisted[] {
      const place = places.get(id);
      if (place === undefined) return [];
      const found: Shortlisted[] = [];
      ids.forEach((other, at) => {
        if (at === place) return;
        const result = compareViews(vectors, place * LENGTH, vectors, at * LENGTH);
        if (result.similarity >= MIN_COPY_SIMILARITY) found.push({ id: other, ...result });
      });
      return found.sort((a, b) => b.similarity - a.similarity).slice(0, SHORTLIST);
    },
  };
};

/** Lines two scans up. Without `turns` the best one is found from small copies. Null below MIN_SIMILARITY. */
export const matchScans = (first: GrayImage, second: GrayImage, turns?: 0 | QuarterTurns): ScanMatch | null => {
  const by = turns ?? compareViews(viewsOf(makeCopy(first)), 0, viewsOf(makeCopy(second)), 0).turns;
  const result = (outer: ScanMatch['outer'], part: Alignment, turned: 0 | QuarterTurns): ScanMatch => {
    const percent = (value: number) => Math.round(value * 10000) / 100;
    const frame: RestoredFrame = { x: percent(part.x), y: percent(part.y), width: percent(part.width), height: percent(part.height) };
    return { similarity: part.similarity, outer, frame: turned ? { ...frame, turns: turned } : frame };
  };
  const turned = turnGray(first, by);
  const inFirst = alignImages(turned, second);
  let inSecond = alignImages(second, turned);
  if (inSecond && (!inFirst || inSecond.similarity > inFirst.similarity)) {
    // A frame turns the outer scan. Here that is the second one, so it is measured again with that one turned.
    if (by) inSecond = alignImages(turnGray(second, opposite(by)), first);
    if (inSecond && (!inFirst || inSecond.similarity > inFirst.similarity)) return result('second', inSecond, opposite(by));
  }
  return inFirst && result('first', inFirst, by);
};
