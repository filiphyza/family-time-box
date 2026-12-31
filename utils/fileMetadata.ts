import { entryBytes, entryNumber, readExif, undeclaredText, undeclaredTexts, userCommentText, utf16Text, utf8Text, type ExifBlock, type ExifEntry } from './exif';
import { MOST_LETTERS } from './fileSource';
import { readXmp } from './xmp';

/**
 * What a TIFF, JPEG, PNG or WebP says about itself, in its own words. Runs in the browser, in the connector
 * and in scripts. Goes from part to part by their lengths and never through the pixels.
 */
export interface FileMetadata {
  title?: string; comment?: string;
  /** Set only for this source, where scanners write their own text, too. */
  commentSource?: 'ImageDescription';
  subject?: string; author?: string; keywords: string[]; software?: string;
  /** 'YYYY-MM-DDTHH:mm:ss'. Like the position only with a camera maker: a scanner's date is not the photo's. */
  taken?: string;
  camera?: { make: string; model?: string };
  gps?: { latitude: number; longitude: number };
  /** As stored, before any turning. */
  pixels?: { width: number; height: number }; dpi?: { x: number; y: number };
}

interface Parts {
  exif?: ExifBlock | null;
  xmp?: Map<string, string[]>;
  iptc?: Map<number, string[]>;
  pixels?: FileMetadata['pixels'];
  dpi?: FileMetadata['dpi'];
}

// Longer parts are damage, or offsets into the pixels of a scan.
const MOST_BYTES = 1 << 22;
// The texts are stored in a cloud record, which holds at most 1 MB.
const MOST_KEYWORDS = 500, LETTERS_OF_KEYWORDS = 32_768;
/** The start of a text, without half of a surrogate pair at its end. */
const cut = (text: string, limit = MOST_LETTERS) => text.length <= limit ? text : text.slice(0, /[\uD800-\uDBFF]/.test(text.charAt(limit - 1)) ? limit - 1 : limit).trimEnd();
export const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0', PHOTOSHOP_HEADER = 'Photoshop 3.0\0', EXIF_HEADER = 'Exif\0\0', PNG_XMP = 'XML:com.adobe.xmp\0';

export const startsWith = (bytes: Uint8Array, text: string, at = 0) => {
  for (let index = 0; index < text.length; index++) if (bytes[at + index] !== text.charCodeAt(index)) return false;
  return true;
};
// Bytes beyond the end count as 0; the callers check lengths against the file.
export const big = (bytes: Uint8Array, at: number, length: number) => { let value = 0; for (let index = 0; index < length; index++) value = value * 256 + (bytes[at + index] ?? 0); return value; };
export const small = (bytes: Uint8Array, at: number, length: number) => { let value = 0; for (let index = length; index--;) value = value * 256 + (bytes[at + index] ?? 0); return value; };

const size = (width = 0, height = 0) => width > 0 && height > 0 ? { width, height } : undefined;
const resolution = (x = 0, y = x, toInch = 1) => {
  const perInch = (value: number) => Math.round(value * toInch * 100) / 100;
  return x > 0 && y > 0 ? { x: perInch(x), y: perInch(y) } : undefined;
};
const xmpOf = (bytes: Uint8Array) => bytes.length <= MOST_BYTES ? readXmp(utf8Text(bytes)) : undefined;
const exifOf = (bytes: Uint8Array) => readExif(startsWith(bytes, EXIF_HEADER) ? bytes.subarray(EXIF_HEADER.length) : bytes);

const TITLE = 5, KEYWORD = 25, AUTHOR = 80, CAPTION = 120;
const readIptc = (bytes: Uint8Array) => {
  const found: Array<{ dataset: number; value: Uint8Array }> = [], counts = new Map([TITLE, KEYWORD, AUTHOR, CAPTION].map(dataset => [dataset, 0]));
  let utf8 = false;
  for (let at = 0; at + 5 <= bytes.length && bytes[at] === 0x1c;) {
    const record = bytes[at + 1], dataset = bytes[at + 2];
    let length = big(bytes, at + 3, 2);
    at += 5;
    if (length & 0x8000) { // the length of a long value's length
      const digits = length & 0x7fff;
      if (digits > 4) break;
      length = big(bytes, at, digits);
      at += digits;
    }
    if (at + length > bytes.length) break;
    const value = bytes.subarray(at, at + length);
    at += length;
    if (record === 1 && dataset === 90) utf8 = startsWith(value, '\x1b%G');
    const count = counts.get(dataset);
    if (record !== 2 || !length || count === undefined || count >= MOST_KEYWORDS) continue;
    counts.set(dataset, count + 1);
    found.push({ dataset, value });
  }
  const values = found.map(({ value }) => value), texts = utf8 ? values.map(utf8Text) : undeclaredTexts(values);
  return new Map([...counts.keys()].map(dataset => [dataset, texts.filter((_, index) => found[index].dataset === dataset)]));
};

/** The IPTC part of Photoshop's resources. */
const readPhotoshop = (bytes: Uint8Array) => {
  for (let at = PHOTOSHOP_HEADER.length; at + 12 <= bytes.length && startsWith(bytes, '8BIM', at);) {
    const id = big(bytes, at + 4, 2), name = bytes[at + 6] + 1;
    const start = at + 6 + name + name % 2 + 4, length = big(bytes, start - 4, 4);
    if (id === 0x0404) return readIptc(bytes.subarray(start, start + length));
    at = start + length + length % 2;
  }
};

const readTiff = (bytes: Uint8Array): Parts => {
  const exif = readExif(bytes);
  if (!exif) return {};
  const part = (tag: number) => { const entry = exif.main.get(tag); return entry && entryBytes(exif, entry); };
  const xmp = part(700), iptc = part(33723);
  return {
    exif, xmp: xmp && xmpOf(xmp), iptc: iptc && iptc.length <= MOST_BYTES ? readIptc(iptc) : undefined,
    pixels: size(entryNumber(exif, exif.main.get(0x0100)), entryNumber(exif, exif.main.get(0x0101))),
  };
};

const readJpeg = (bytes: Uint8Array): Parts => {
  const parts: Parts = {};
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; } // filling
    const length = big(bytes, at + 2, 2);
    if (marker === 0xda || marker === 0xd9 || length < 2) break; // the picture itself starts
    const body = bytes.subarray(at + 4, at + 2 + length);
    if (marker === 0xe0 && startsWith(body, 'JFIF\0') && (body[7] === 1 || body[7] === 2)) parts.dpi ??= resolution(big(body, 8, 2), big(body, 10, 2), body[7] === 2 ? 2.54 : 1);
    else if (marker === 0xe1 && startsWith(body, EXIF_HEADER)) parts.exif ??= exifOf(body);
    else if (marker === 0xe1 && startsWith(body, XMP_HEADER)) parts.xmp ??= xmpOf(body.subarray(XMP_HEADER.length));
    else if (marker === 0xed && startsWith(body, PHOTOSHOP_HEADER)) parts.iptc ??= readPhotoshop(body);
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) parts.pixels ??= size(big(body, 3, 2), big(body, 1, 2));
    at += 2 + length;
  }
  return parts;
};

const readPng = (bytes: Uint8Array): Parts => {
  const parts: Parts = {};
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = big(bytes, at, 4), body = bytes.subarray(at + 8, at + 8 + length), is = (type: string) => startsWith(bytes, type, at + 4);
    if (is('IHDR')) parts.pixels ??= size(big(body, 0, 4), big(body, 4, 4));
    else if (is('pHYs') && body[8] === 1) parts.dpi ??= resolution(big(body, 0, 4), big(body, 4, 4), 0.0254);
    else if (is('eXIf')) parts.exif ??= exifOf(body);
    else if (is('iTXt') && startsWith(body, PNG_XMP) && body[PNG_XMP.length] === 0) { // 1: compressed, which XMP should not be
      const language = body.indexOf(0, PNG_XMP.length + 2), keyword = language < 0 ? -1 : body.indexOf(0, language + 1);
      if (keyword >= 0) parts.xmp ??= xmpOf(body.subarray(keyword + 1));
    } else if (is('IEND')) break;
    at += 12 + length;
  }
  return parts;
};

const readWebp = (bytes: Uint8Array): Parts => {
  const parts: Parts = {};
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = small(bytes, at + 4, 4), body = bytes.subarray(at + 8, at + 8 + length), is = (type: string) => startsWith(bytes, type, at);
    if (is('VP8X') && body.length >= 10) parts.pixels ??= size(small(body, 4, 3) + 1, small(body, 7, 3) + 1);
    else if (is('VP8 ') && startsWith(body, '\x9d\x01\x2a', 3)) parts.pixels ??= size(small(body, 6, 2) & 0x3fff, small(body, 8, 2) & 0x3fff);
    else if (is('VP8L') && body[0] === 0x2f && body.length >= 5) parts.pixels ??= size((small(body, 1, 2) & 0x3fff) + 1, (small(body, 2, 3) >> 6 & 0x3fff) + 1);
    else if (is('EXIF')) parts.exif ??= exifOf(body);
    else if (is('XMP ')) parts.xmp ??= xmpOf(body);
    at += 8 + length + length % 2;
  }
  return parts;
};

const readParts = (bytes: Uint8Array): Parts => {
  if (startsWith(bytes, '\xff\xd8')) return readJpeg(bytes);
  if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) return readPng(bytes);
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return readWebp(bytes);
  return readTiff(bytes);
};

const takenAt = (text = '') => {
  const [, date, time] = /^(\d{4}:\d\d:\d\d)[ T](\d\d:\d\d:\d\d)/.exec(text) ?? [];
  if (!date) return undefined;
  const taken = `${date.replaceAll(':', '-')}T${time}`, parsed = new Date(`${taken}Z`);
  // A day that does not exist becomes another one, or no date at all.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(taken) && !taken.startsWith('0000') ? taken : undefined;
};

/** Each keyword once, as many as a record can hold. */
const limitKeywords = (words: string[]) => {
  const kept = new Set<string>();
  let left = LETTERS_OF_KEYWORDS;
  for (const word of words) {
    if (kept.size >= MOST_KEYWORDS || !left) break;
    const text = cut(word.trim(), Math.min(left, MOST_LETTERS));
    if (!text || kept.has(text)) continue;
    kept.add(text);
    left -= text.length;
  }
  return [...kept];
};

const describe = ({ exif, xmp, iptc, pixels, dpi }: Parts): FileMetadata => {
  // What follows the first zero is left over from an older, longer text.
  const whole = (entry: ExifEntry | undefined, decode: (bytes: Uint8Array) => string) => {
    const bytes = exif && entry && entryBytes(exif, entry);
    return bytes && bytes.length <= MOST_BYTES ? decode(bytes).split('\0', 1)[0].trim() || undefined : undefined;
  };
  const text = (...source: Parameters<typeof whole>) => { const value = whole(...source); return value && cut(value); };
  const utf16 = (bytes: Uint8Array) => utf16Text(bytes);
  const windows = (tag: number) => text(exif?.main.get(tag), utf16);
  const plain = (tag: number, directory = exif?.main) => text(directory?.get(tag), undeclaredText);
  const number = (tag: number, directory = exif?.main, index = 0) => exif ? entryNumber(exif, directory?.get(tag), index) : undefined;
  const joined = (values?: string[]) => cut(values?.filter(Boolean).join('; ') ?? '') || undefined;
  const listed = (name: string) => joined(xmp?.get(name));
  const record = (dataset: number) => joined(iptc?.get(dataset));

  const title = windows(0x9c9b) ?? listed('dc:title') ?? record(TITLE);
  const description = plain(0x010e);
  const ownComment = windows(0x9c9c) ?? listed('exif:UserComment') ?? listed('dc:description') ?? record(CAPTION)
    ?? text(exif?.exif?.get(0x9286), bytes => userCommentText(bytes));
  const comment = ownComment ?? (description === title ? undefined : description); // Windows writes the title there, too
  const keywords = [...whole(exif?.main.get(0x9c9e), utf16)?.split(';') ?? [], ...xmp?.get('dc:subject') ?? [], ...iptc?.get(KEYWORD) ?? []];

  const make = plain(0x010f), model = plain(0x0110);
  const degrees = (tag: number, positive: string, negative: string, limit: number) => {
    const letter = plain(tag, exif?.gps)?.toUpperCase();
    const [whole, minutes, seconds] = [0, 1, 2].map(index => number(tag + 1, exif?.gps, index));
    if (letter !== positive && letter !== negative || whole === undefined || minutes === undefined) return undefined;
    const value = whole + minutes / 60 + (seconds ?? 0) / 3600; // some leave the seconds as 0/0
    return value <= limit ? letter === negative ? -value : value : undefined;
  };
  const latitude = make && degrees(1, 'N', 'S', 90), longitude = make && degrees(3, 'E', 'W', 180);
  const unit = number(0x0128) ?? 2;

  const found: Omit<FileMetadata, 'keywords'> = {
    title, comment, commentSource: comment && !ownComment ? 'ImageDescription' : undefined, subject: windows(0x9c9f), author: windows(0x9c9d) ?? listed('dc:creator') ?? record(AUTHOR) ?? plain(0x013b),
    software: plain(0x0131) ?? listed('xmp:CreatorTool'),
    taken: make ? takenAt(plain(0x9003, exif?.exif)) : undefined,
    camera: make ? model ? { make, model } : { make } : undefined,
    gps: typeof latitude === 'number' && typeof longitude === 'number' ? { latitude, longitude } : undefined,
    pixels, dpi: (unit === 2 || unit === 3 ? resolution(number(0x011a), number(0x011b), unit === 3 ? 2.54 : 1) : undefined) ?? dpi,
  };
  // Without empty fields, which the cloud database refuses.
  return { ...Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined)), keywords: limitKeywords(keywords) };
};

/** Never throws; a file that cannot be read gives no texts and no keywords. */
export const readFileMetadata = (bytes: Uint8Array): FileMetadata => {
  try { return describe(readParts(bytes)); }
  catch { return { keywords: [] }; }
};
