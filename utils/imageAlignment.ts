// Finds which part of a scan a restored version shows. Image models return fixed formats: when they
// remove a border, they may stretch the picture to fill the format. Comparing the two pictures tells
// both the crop and the stretch. Plain arithmetic on small grayscale copies, without any browser API.

export interface GrayImage { width: number; height: number; data: Float32Array }
/** A part of an image, in fractions of its width and height. */
export interface Area { x: number; y: number; width: number; height: number }
export interface Alignment extends Area { similarity: number }

/** Below this the measurement is not trusted. Pictures of different things reach 0.28, heavily repaired prints 0.57. */
export const MIN_SIMILARITY = 0.42;
/** The working size: copies larger than this add time, not accuracy. */
export const ALIGNMENT_EDGE = 384;

const COARSE_EDGE = 48;
const MIDDLE_EDGE = 128;
const SMALLEST_PART = 0.35;
const MAX_STRETCH = 1.7;
const OVERHANG = 0.03; // a model may add a sliver at the edges
const CANDIDATES = 8;
const BLOCKS = 10; // per side
const FLAT = 4; // variance of gray values, 0-255
const CLEARLY = 0.02; // a part has to match this much better than the whole scan
const WHOLE: Area = { x: 0, y: 0, width: 1, height: 1 };

/** Averages the pixels each new pixel covers. */
export const resample = (image: GrayImage, width: number, height: number): GrayImage => {
  const spans = (from: number, to: number) => Array.from({ length: to }, (_, index) => {
    const start = index * from / to, end = (index + 1) * from / to;
    const parts: [number, number][] = [];
    for (let at = Math.floor(start); at < Math.min(from, Math.ceil(end)); at++) {
      const share = Math.min(end, at + 1) - Math.max(start, at);
      if (share > 1e-9) parts.push([at, share / (end - start)]);
    }
    return parts;
  });
  const columns = spans(image.width, width), rows = spans(image.height, height);
  const narrow = new Float32Array(width * image.height);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < width; x++) {
    let sum = 0;
    for (const [at, share] of columns[x]) sum += image.data[y * image.width + at] * share;
    narrow[y * width + x] = sum;
  }
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (const [at, share] of rows[y]) {
    for (let x = 0; x < width; x++) data[y * width + x] += narrow[at * width + x] * share;
  }
  return { width, height, data };
};

const fit = (image: GrayImage, edge: number): GrayImage => {
  const scale = Math.min(1, edge / Math.max(image.width, image.height));
  return scale === 1 ? image : resample(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
};

/** Every size and position on tiny copies; returns the best few that differ from each other. */
const search = (scan: GrayImage, picture: GrayImage): Alignment[] => {
  const { width, height } = scan;
  const sums = new Float64Array((width + 1) * (height + 1)), squares = new Float64Array(sums.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = scan.data[y * width + x], at = (y + 1) * (width + 1) + x + 1;
    sums[at] = value + sums[at - 1] + sums[at - width - 1] - sums[at - width - 2];
    squares[at] = value * value + squares[at - 1] + squares[at - width - 1] - squares[at - width - 2];
  }
  const total = (table: Float64Array, x: number, y: number, w: number, h: number) =>
    table[(y + h) * (width + 1) + x + w] - table[y * (width + 1) + x + w] - table[(y + h) * (width + 1) + x] + table[y * (width + 1) + x];
  const found: Alignment[] = [];
  const shape = picture.width / picture.height;
  for (let w = Math.ceil(width * SMALLEST_PART); w <= width; w++) for (let h = Math.ceil(height * SMALLEST_PART); h <= height; h++) {
    const stretch = w / h / shape;
    // Neighbouring sizes look alike this small; every second one is enough, and always the full size.
    if (stretch > MAX_STRETCH || stretch < 1 / MAX_STRETCH || ((width - w) % 2 || (height - h) % 2)) continue;
    const { data } = resample(picture, w, h);
    const count = w * h;
    let mean = 0, spread = 0;
    for (const value of data) mean += value / count;
    for (let at = 0; at < count; at++) { data[at] -= mean; spread += data[at] * data[at]; }
    let best: Alignment | undefined;
    for (let y = 0; y <= height - h; y++) for (let x = 0; x <= width - w; x++) {
      const sum = total(sums, x, y, w, h), variance = total(squares, x, y, w, h) - sum * sum / count;
      if (variance <= 1e-6 || spread <= 1e-6) continue;
      let product = 0;
      for (let row = 0; row < h; row++) {
        const from = (y + row) * width + x, own = row * w;
        for (let column = 0; column < w; column++) product += data[own + column] * scan.data[from + column];
      }
      const similarity = product / Math.sqrt(variance * spread);
      if (!best || similarity > best.similarity) best = { x: x / width, y: y / height, width: w / width, height: h / height, similarity };
    }
    if (best) found.push(best);
  }
  const chosen: Alignment[] = [];
  for (const item of found.sort((a, b) => b.similarity - a.similarity)) {
    if (chosen.length === CANDIDATES) break;
    if (!chosen.some(other => (['x', 'y', 'width', 'height'] as const).every(side => Math.abs(other[side] - item[side]) < 0.05))) chosen.push(item);
  }
  return chosen;
};

/**
 * How alike the picture and a part of the scan are, up to 1: the mean over small blocks, each compared on its own.
 * A border that was painted over spoils its own blocks and nothing else. Compared as a whole, it would pull the
 * measurement towards a part without border, as if the picture had been stretched.
 */
const compare = (scan: GrayImage, picture: GrayImage, [left, top, right, bottom]: number[]): number => {
  const { width, height, data } = picture;
  const columns = new Int32Array(width), shares = new Float32Array(width);
  const place = (part: number, size: number) => Math.max(0, Math.min(size - 1.001, part * size - 0.5));
  for (let x = 0; x < width; x++) {
    const at = place(left + (x + 0.5) / width * (right - left), scan.width);
    columns[x] = Math.floor(at); shares[x] = at - columns[x];
  }
  let sum = 0, blocks = 0;
  for (let blockRow = 0; blockRow < BLOCKS; blockRow++) {
    const tables = Array.from({ length: BLOCKS }, () => [0, 0, 0, 0, 0, 0]);
    for (let y = Math.floor(blockRow * height / BLOCKS); y < Math.floor((blockRow + 1) * height / BLOCKS); y++) {
      const at = place(top + (y + 0.5) / height * (bottom - top), scan.height);
      const row = Math.floor(at), share = at - row, upper = row * scan.width, lower = upper + scan.width;
      for (let block = 0; block < BLOCKS; block++) {
        const table = tables[block];
        for (let x = Math.floor(block * width / BLOCKS); x < Math.floor((block + 1) * width / BLOCKS); x++) {
          const column = columns[x], part = shares[x];
          const one = (scan.data[upper + column] * (1 - part) + scan.data[upper + column + 1] * part) * (1 - share)
            + (scan.data[lower + column] * (1 - part) + scan.data[lower + column + 1] * part) * share;
          const other = data[y * width + x];
          table[0]++; table[1] += one; table[2] += other; table[3] += one * one; table[4] += other * other; table[5] += one * other;
        }
      }
    }
    for (const [count, a, b, aa, bb, ab] of tables) {
      if (!count) continue;
      const other = bb - b * b / count;
      if (other / count < FLAT) continue; // an even area fits anywhere
      blocks++;
      const spread = (aa - a * a / count) * other;
      if (spread > 1e-6) sum += Math.max(0, (ab - a * b / count) / Math.sqrt(spread));
    }
  }
  return blocks < BLOCKS ? -1 : sum / blocks;
};

/** Moves the edges, alone and in pairs, for as long as the pictures become more alike. */
const refine = (scan: GrayImage, picture: GrayImage, start: Area, firstStep: number, lastStep: number): Alignment => {
  let edges = [start.x, start.y, start.x + start.width, start.y + start.height];
  let similarity = compare(scan, picture, edges);
  const moves = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [1, 0, 1, 0], [0, 1, 0, 1], [1, 0, -1, 0], [0, 1, 0, -1]];
  for (let step = firstStep; step >= lastStep; step /= 2) for (let improved = true; improved;) {
    improved = false;
    for (const move of moves) for (const direction of [step, -step]) {
      const next = edges.map((edge, index) => edge + move[index] * direction);
      if (next.some(edge => edge < -OVERHANG || edge > 1 + OVERHANG) || next[2] - next[0] < SMALLEST_PART || next[3] - next[1] < SMALLEST_PART) continue;
      const result = compare(scan, picture, next);
      if (result > similarity + 1e-7) { edges = next; similarity = result; improved = true; }
    }
  }
  return { x: edges[0], y: edges[1], width: edges[2] - edges[0], height: edges[3] - edges[1], similarity };
};

/** The part of `scan` that `picture` shows, or null when they cannot be matched. */
export const alignImages = (scan: GrayImage, picture: GrayImage): Alignment | null => {
  if (Math.min(scan.width, scan.height, picture.width, picture.height) < 8) return null;
  const middle = [fit(scan, MIDDLE_EDGE), fit(picture, MIDDLE_EDGE)] as const;
  let best: Alignment | undefined;
  // Most restorations keep the framing, so that is always tried too.
  for (const candidate of [WHOLE, ...search(fit(scan, COARSE_EDGE), fit(picture, COARSE_EDGE))]) {
    const result = refine(...middle, candidate, 0.02, 0.002);
    if (!best || result.similarity > best.similarity) best = result;
  }
  if (!best || best.similarity < MIN_SIMILARITY) return null;
  const large = [fit(scan, ALIGNMENT_EDGE), fit(picture, ALIGNMENT_EDGE)] as const;
  const result = refine(...large, best, 0.004, 0.0002);
  // Repairs move the best match by a hair; that is no crop.
  const whole = compare(...large, [0, 0, 1, 1]);
  if (whole > result.similarity - CLEARLY) return whole < MIN_SIMILARITY ? null : { ...WHOLE, similarity: whole };
  return result.similarity < MIN_SIMILARITY ? null : result;
};
