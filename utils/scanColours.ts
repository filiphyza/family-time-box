/**
 * The colours of a scan as the web shows them. A scanner writes its colours in its own way, and a colour profile beside
 * them that says how to read them. The JPEG made of a scan has no profile, so its numbers have to be those of sRGB;
 * with the plain numbers of a scanner (often "gamma 1.8") the picture is too dark.
 */

/** XYZ (D50, as in every profile) to linear sRGB. */
const TO_SRGB = [[3.1341359, -1.6173863, -0.4906620], [-0.9787955, 1.9162544, 0.0334427], [0.0719554, -0.2289768, 1.4053860]];
const STEPS = 65535;
const toWeb = (light: number) => 255 * (light <= 0.0031308 ? 12.92 * light : 1.055 * light ** (1 / 2.4) - 0.055);
let webValues: Uint8Array | undefined;

/** The light of each of the 256 values of a channel, or undefined for a curve of another kind. */
const readCurve = (view: DataView, at: number): number[] | undefined => {
  const kind = view.getUint32(at), values = Array.from({ length: 256 }, (_, value) => value / 255);
  if (kind === 0x63757276) { // curv
    const count = view.getUint32(at + 8), entry = (index: number) => view.getUint16(at + 12 + 2 * index);
    if (count === 0) return values;
    if (count === 1) return values.map(value => value ** (entry(0) / 256));
    return values.map(value => {
      const place = value * (count - 1), below = Math.min(Math.floor(place), count - 2);
      return (entry(below) + (entry(below + 1) - entry(below)) * (place - below)) / 65535;
    });
  }
  if (kind !== 0x70617261) return undefined; // para
  const type = view.getUint16(at + 8), count = [1, 3, 4, 5, 7][type];
  if (!count) return undefined;
  const [g, a = 1, b = 0, c = 0, d = -Infinity, e = 0, f = 0] = Array.from({ length: count }, (_, index) => view.getInt32(at + 12 + 4 * index) / 65536);
  if (type === 1 || type === 2) return values.map(value => (value >= -b / a ? (a * value + b) ** g : 0) + c);
  return values.map(value => value >= d ? (a * value + b) ** g + e : c * value + f);
};

interface Profile { curves: number[][]; matrix?: number[][] }

const readProfile = (bytes: Uint8Array): Profile | undefined => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  const tags = new Map(Array.from({ length: Math.min(view.getUint32(128), 200) }, (_, index) => [text(132 + 12 * index), view.getUint32(136 + 12 * index)]));
  const curvesOf = (names: string[]) => {
    const curves = names.map(name => tags.has(name) ? readCurve(view, tags.get(name)!) : undefined);
    return curves.every(curve => curve?.every(Number.isFinite)) ? curves as number[][] : undefined;
  };
  if (text(20) !== 'XYZ ') return undefined;
  if (text(16) === 'GRAY') { const curves = curvesOf(['kTRC', 'kTRC', 'kTRC']); return curves && { curves }; }
  const primaries = ['rXYZ', 'gXYZ', 'bXYZ'].map(name => tags.get(name)), curves = curvesOf(['rTRC', 'gTRC', 'bTRC']);
  if (text(16) !== 'RGB ' || !curves || primaries.includes(undefined)) return undefined;
  const xyz = primaries.map(at => [8, 12, 16].map(offset => view.getInt32(at! + offset) / 65536));
  const matrix = TO_SRGB.map(row => xyz.map(primary => row.reduce((sum, part, axis) => sum + part * primary[axis], 0)));
  // With the primaries of sRGB, as most scanners have, each channel stands for itself.
  return matrix.every((row, to) => row.every((part, from) => Math.abs(part - (to === from ? 1 : 0)) < 0.005)) ? { curves } : { curves, matrix };
};

/** Changes `rgba` in place. Without a profile, or with one of another kind, the numbers stay as they are. */
export const toWebColours = (rgba: Uint8Array, profile: unknown): void => {
  if (!(Array.isArray(profile) || profile instanceof Uint8Array) || profile.length < 132) return;
  let read: Profile | undefined;
  try { read = readProfile(Uint8Array.from(profile)); } catch { return; } // it breaks off; the picture is worth more than its profile
  if (!read) return;
  const { curves, matrix } = read;
  if (!matrix) {
    const values = curves.map(curve => Uint8Array.from(curve, light => Math.round(Math.min(255, Math.max(0, toWeb(light))))));
    for (let at = 0; at < rgba.length; at += 4) for (let channel = 0; channel < 3; channel++) rgba[at + channel] = values[channel][rgba[at + channel]];
    return;
  }
  const web = webValues ??= Uint8Array.from({ length: STEPS + 1 }, (_, step) => Math.round(toWeb(step / STEPS)));
  const [red, green, blue] = curves, parts = matrix.map(row => row.map(part => part * STEPS));
  for (let at = 0; at < rgba.length; at += 4) {
    const r = red[rgba[at]], g = green[rgba[at + 1]], b = blue[rgba[at + 2]];
    for (let channel = 0; channel < 3; channel++) {
      const [ofRed, ofGreen, ofBlue] = parts[channel];
      rgba[at + channel] = web[Math.min(STEPS, Math.max(0, Math.round(ofRed * r + ofGreen * g + ofBlue * b)))];
    }
  }
};
