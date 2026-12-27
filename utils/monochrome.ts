// Tells a black and white photo from a color one, also when the print has yellowed or was toned.
// A tint gives every pixel of the same brightness the same color. In a color photo those differ.

const GROUPS = 10;
// How far colors may stray from the tint (CIE Lab units): the most colorful tenth of the photo, and its most colorful
// 3 %, which catches a small colored thing in a gray scene. Set on about 1200 family scans and thumbnails, between
// black and white photos and the first color ones; what lies in between counts as unclear.
const EVEN_TINT = { tenth: 3.2, detail: 6 };
// Old prints yellow unevenly, so equally bright spots differ in strength but not in hue: all of them lean to the same
// yellow or brown. Only the hue is compared then.
const AGED_TINT = { tenth: 3, detail: 4.5, minHue: 40, maxHue: 115 };

const linear = Float64Array.from({ length: 256 }, (_, value) => {
  const part = value / 255;
  return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
});
const curve = (value: number) => value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116;

const share = (values: number[], part: number) => [...values].sort((a, b) => a - b)[Math.floor(values.length * part)];
const median = (values: number[]) => share(values, 0.5);
const within = (strays: number[], limit: { tenth: number; detail: number }) => share(strays, 0.9) <= limit.tenth && share(strays, 0.97) <= limit.detail;

/** `data` is RGBA, best of a photo scaled down to about 100 pixels, which evens out grain. */
export const isMonochrome = ({ data, width, height }: { data: ArrayLike<number>; width: number; height: number }): boolean => {
  // The edges may show the scanner, an album page or yellowed paper.
  const [left, top] = [Math.floor(width * 0.06), Math.floor(height * 0.06)];
  const pixels: { light: number; a: number; b: number }[] = [];
  for (let y = top; y < height - top; y++) for (let x = left; x < width - left; x++) {
    const at = (y * width + x) * 4;
    const [red, green, blue] = [linear[data[at]], linear[data[at + 1]], linear[data[at + 2]]];
    const fx = curve((0.4124 * red + 0.3576 * green + 0.1805 * blue) / 0.95047);
    const fy = curve(0.2126 * red + 0.7152 * green + 0.0722 * blue);
    const fz = curve((0.0193 * red + 0.1192 * green + 0.9505 * blue) / 1.08883);
    pixels.push({ light: fy, a: 500 * (fx - fy), b: 200 * (fy - fz) });
  }
  if (pixels.length < GROUPS) return false;
  pixels.sort((one, other) => one.light - other.light);
  // How far each pixel is from the usual value among pixels of about the same brightness.
  const strays = (values: number[]) => Array.from({ length: GROUPS }, (_, group) => {
    const alike = values.slice(Math.floor(values.length * group / GROUPS), Math.floor(values.length * (group + 1) / GROUPS));
    const usual = median(alike);
    return alike.map(value => value - usual);
  }).flat();
  const [strayA, strayB] = [strays(pixels.map(pixel => pixel.a)), strays(pixels.map(pixel => pixel.b))];
  if (within(strayA.map((a, index) => Math.hypot(a, strayB[index])), EVEN_TINT)) return true;

  const [tintA, tintB] = [median(pixels.map(pixel => pixel.a)), median(pixels.map(pixel => pixel.b))];
  const hue = Math.atan2(tintB, tintA) * 180 / Math.PI;
  if (hue < AGED_TINT.minHue || hue > AGED_TINT.maxHue) return false;
  const strength = Math.hypot(tintA, tintB);
  const toward = pixels.map(({ a, b }) => (a * tintA + b * tintB) / strength);
  const aside = pixels.map(({ a, b }) => (b * tintA - a * tintB) / strength);
  return share(toward, 0.03) > 0 && within(strays(aside).map(Math.abs), AGED_TINT);
};

/** Whether the photo is black and white, however yellowed. False when it is in color, unclear or cannot be read here. */
export const looksMonochrome = async (image: { mimeType: string; data: string }): Promise<boolean> => {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return false;
  let bitmap: ImageBitmap | undefined;
  try {
    const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
    bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType }));
    // In two steps, since one big step skips pixels in some browsers and keeps the grain.
    const shrink = (source: ImageBitmap | HTMLCanvasElement, edge: number) => {
      const scale = Math.min(1, edge / Math.max(source.width, source.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      return { canvas, context };
    };
    const { canvas, context } = shrink(shrink(bitmap, 384).canvas, 96);
    return isMonochrome(context.getImageData(0, 0, canvas.width, canvas.height));
  } catch { return false; } // Only a help for the model; the restoration goes on without it.
  finally { bitmap?.close(); }
};
