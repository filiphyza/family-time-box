import type { DownloadDetails } from './downloadDetails';
import { entryNumber, readExif, type ExifBlock } from './exif';
import { big, EXIF_HEADER, PHOTOSHOP_HEADER, PNG_XMP, readFileMetadata, small, startsWith, XMP_HEADER } from './fileMetadata';
import { isDeviceText } from './fileDetails';
import { appendExif, cleanText, shortened, withoutOutdated } from './writeExif';
import { FTB, mergeXmp, type StoredPixels } from './writeXmp';
import { readXmp } from './xmp';

/** Writes details into a JPEG, PNG or WebP. The picture data stays the same, byte for byte. */

const latin = (text: string) => Uint8Array.from(text, letter => letter.charCodeAt(0));
const joined = (...parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};
const bigBytes = (value: number, length: number) => Uint8Array.from({ length }, (_, index) => value / 256 ** (length - 1 - index) & 255);
const smallBytes = (value: number, length: number) => bigBytes(value, length).reverse();

const exifBlock = (bytes: Uint8Array) => readExif(startsWith(bytes, EXIF_HEADER) ? bytes.subarray(EXIF_HEADER.length) : bytes);
const newExif = (block: ExifBlock | null, details: DownloadDetails, limit = Infinity) => appendExif(block, details, limit) ?? (block && withoutOutdated(block, details));

/** `ownTexts`: what the picture says itself, for photos whose file details the app does not have. */
type Given = DownloadDetails & { ownTexts?: DownloadDetails['imported'] };
const NOTHING: DownloadDetails = { keywords: [], people: [], faces: [], enhanced: false };

/** What may be shortened when a packet is too long, in this order, and how much of it is always left. */
const LONG_TEXTS: { least: number; length: (details: DownloadDetails) => number; cut: (details: DownloadDetails, length: number) => DownloadDetails }[] = [
  { least: 500, length: ({ comment = '' }) => comment.length, cut: (details, length) => ({ ...details, comment: shortened(details.comment ?? '', length) }) },
  { least: 0, length: ({ imported }) => imported?.comment?.length ?? 0, cut: (details, length) => ({ ...details, imported: { ...details.imported, comment: shortened(details.imported?.comment ?? '', length) } }) },
  { least: 0, length: ({ imported }) => imported?.keywords?.length ?? 0, cut: (details, length) => ({ ...details, imported: { ...details.imported, keywords: [...details.imported?.keywords?.slice(0, length) ?? [], '…'] } }) },
  { least: 0, length: ({ imported }) => imported?.title?.length ?? 0, cut: (details, length) => ({ ...details, imported: { ...details.imported, title: shortened(details.imported?.title ?? '', length) } }) },
];
const newXmp = (packet: string | null, { ownTexts, ...given }: Given, pixels?: StoredPixels, limit = Infinity): Uint8Array | null => {
  // An earlier download may have kept the first import already; the picture's own texts are then the app's.
  const before = given.imported ? '' : mergeXmp(packet, NOTHING), kept = before.includes(FTB) ? readXmp(before) : undefined;
  const imported = given.imported ?? (kept ? { title: kept.get('ftb:ImportedTitle')?.[0], comment: kept.get('ftb:ImportedComment')?.[0], keywords: kept.get('ftb:ImportedKeywords') } : ownTexts);
  // Under another prefix they are not read, but stay as they are.
  const details = imported && Object.values(imported).some(Boolean) ? { ...given, imported } : given;
  const written = (shorter: DownloadDetails) => { const bytes = new TextEncoder().encode(mergeXmp(packet, shorter, pixels)); return bytes.length <= limit ? bytes : undefined; };
  let shorter = details, found = written(details);
  for (const { least, length, cut } of LONG_TEXTS) {
    if (found) return found;
    let low = least, high = length(shorter); // `high` letters are too many
    if (high <= low) continue;
    while (high - low > 1) {
      const middle = low + high >> 1, fits = written(cut(shorter, middle));
      if (fits) { found = fits; low = middle; } else high = middle;
    }
    shorter = cut(shorter, low);
    found ??= written(shorter);
  }
  // No room for anything new. At least what the family has corrected must not come back.
  return found ?? written(NOTHING) ?? null;
};
const packetText = (bytes?: Uint8Array) => bytes ? new TextDecoder().decode(bytes).replace(/\0+$/, '') : null;

const storedPixels = (pixels: { width: number; height: number } | undefined, block: ExifBlock | null): StoredPixels | undefined =>
  pixels && { ...pixels, orientation: (block && entryNumber(block, block.main.get(0x0112))) ?? 1 };

// ---- JPEG

const MOST_IN_SEGMENT = 65_533, EXTENDED_HEADER = 'http://ns.adobe.com/xmp/extension/\0', MPF_HEADER = 'MPF\0';
interface Segment { marker: number; start: number; body: Uint8Array; bytes: Uint8Array }

/** The segments before the first one that belongs to the picture, and where that starts. null: the file is cut off or no JPEG. */
const jpegSegments = (bytes: Uint8Array) => {
  const head: Segment[] = [], later: Segment[] = [];
  let picture = 0, scans = 0;
  for (let at = 2; ;) {
    const start = at;
    while (bytes[at] === 0xff) at++; // filling
    if (at === start || at >= bytes.length) { // rubbish between two segments, which programs skip
      picture ||= start;
      at = bytes.indexOf(0xff, at);
      if (at < 0) return null;
      continue;
    }
    const marker = bytes[at++];
    if (marker === 0xd9) return scans ? { head, later, picture } : null;
    if (marker === 0 || marker === 1 || marker >= 0xd0 && marker <= 0xd8) { picture ||= start; continue; }
    const length = big(bytes, at, 2), end = at + length;
    if (length < 2 || end > bytes.length) return null;
    const isMetadata = marker >= 0xe0 && marker <= 0xef || marker === 0xfe, segment = { marker, start, body: bytes.subarray(at + 2, end), bytes: bytes.subarray(start, end) };
    if (!isMetadata) picture ||= start;
    if (isMetadata && !scans) (picture ? later : head).push(segment);
    at = end;
    if (marker !== 0xda) continue;
    scans++;
    for (;;) { // the picture data ends at the next real marker
      at = bytes.indexOf(0xff, at);
      if (at < 0 || at + 1 >= bytes.length) return null;
      if (bytes[at + 1] !== 0 && (bytes[at + 1] < 0xd0 || bytes[at + 1] > 0xd7)) break;
      at += 2;
    }
  }
};
const jpegSegment = (marker: number, ...parts: Uint8Array[]) => { const body = joined(...parts); return joined(new Uint8Array([0xff, marker]), bigBytes(body.length + 2, 2), body); };

/** IPTC records without title, keywords, author and caption, which the EXIF and XMP parts say now. */
const withoutIptcTexts = (bytes: Uint8Array) => {
  const kept: Uint8Array[] = [];
  let at = 0;
  while (at + 5 <= bytes.length && bytes[at] === 0x1c) {
    let start = at + 5, length = big(bytes, at + 3, 2);
    if (length & 0x8000) { const digits = length & 0x7fff; if (digits > 4) break; length = big(bytes, start, digits); start += digits; }
    if (start + length > bytes.length) break;
    if (bytes[at + 1] !== 2 || ![5, 25, 80, 120].includes(bytes[at + 2])) kept.push(bytes.subarray(at, start + length));
    at = start + length;
  }
  return joined(...kept, bytes.subarray(at));
};
/** Photoshop's resources, which may go on in the next segment, or undefined when they hold no such texts. */
const newPhotoshop = (segments: Segment[]): Uint8Array | undefined => {
  const parts = segments.map(({ body }) => body.subarray(PHOTOSHOP_HEADER.length));
  // Some programs leave out the filling of the last resource.
  const bytes = joined(...parts.flatMap((part, index) => part.length % 2 && parts[index + 1] && startsWith(parts[index + 1], '8BIM') ? [part, new Uint8Array(1)] : [part]));
  const kept: Uint8Array[] = [];
  let at = 0, changed = false;
  while (at + 12 <= bytes.length && startsWith(bytes, '8BIM', at)) {
    const name = bytes[at + 6] + 1, start = at + 6 + name + name % 2 + 4, length = big(bytes, start - 4, 4), end = Math.min(bytes.length, start + length + length % 2);
    if (start + length > bytes.length) break;
    const records = big(bytes, at + 4, 2) === 0x0404 ? withoutIptcTexts(bytes.subarray(start, start + length)) : undefined;
    if (records && records.length !== length) {
      changed = true;
      if (records.length) kept.push(bytes.subarray(at, start - 4), bigBytes(records.length, 4), records, new Uint8Array(records.length % 2));
    } else if (big(bytes, at + 4, 2) !== 0x0425) kept.push(bytes.subarray(at, end)); // the checksum of the old records
    at = end;
  }
  return changed ? joined(...kept, bytes.subarray(at)) : undefined;
};

/** The list of further pictures in the file (a depth map, a preview). It counts from its own place, and it knows the length of the first picture. */
const newPictureList = (segment: Segment, moved: number, pictureMoved: number) => {
  const bytes = new Uint8Array(segment.bytes), body = bytes.subarray(bytes.length - segment.body.length + MPF_HEADER.length), block = readExif(body), entry = block?.main.get(0xb002);
  if (!block || !entry) return bytes;
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const add = (at: number, value: number) => view.setUint32(at, view.getUint32(at, block.littleEndian) + value, block.littleEndian);
  for (let at = entry.offset; at + 16 <= entry.offset + entry.count; at += 16) {
    if (view.getUint32(at + 8, block.littleEndian)) add(at + 8, pictureMoved - moved);
    else if (at === entry.offset) add(at + 4, pictureMoved);
  }
  return bytes;
};

const writeJpeg = (picture: Uint8Array, details: Given, pixels: { width: number; height: number } | undefined) => {
  const found = jpegSegments(picture);
  if (!found) return null;
  const { head, later } = found, all = [...head, ...later];
  const isPart = (marker: number, header: string) => (segment: Segment) => segment.marker === marker && startsWith(segment.body, header);
  const isExif = isPart(0xe1, EXIF_HEADER), isXmp = isPart(0xe1, XMP_HEADER), isExtended = isPart(0xe1, EXTENDED_HEADER), isPhotoshop = isPart(0xed, PHOTOSHOP_HEADER), isPictureList = isPart(0xe2, MPF_HEADER);
  const isFirst = (segment: Segment) => segment.marker === 0xe0 && (startsWith(segment.body, 'JFIF\0') || startsWith(segment.body, 'JFXX\0'));

  const exifs = all.filter(isExif), source = exifs.find(({ body }) => exifBlock(body)), block = source ? exifBlock(source.body) : null;
  // Large camera data goes on in the next segment. There is no room for more, and nothing may come between.
  const goesOn: Segment[] = [];
  for (const segment of source && head.includes(source) ? head.slice(head.indexOf(source) + 1) : []) { if (!isExif(segment) || exifBlock(segment.body)) break; goesOn.push(segment); }
  const exif = goesOn.length ? withoutOutdated(block!, details) : newExif(block, details, MOST_IN_SEGMENT - EXIF_HEADER.length);

  const old = packetText(all.find(isXmp)?.body.subarray(XMP_HEADER.length)), extended = all.find(isExtended), limit = MOST_IN_SEGMENT - XMP_HEADER.length;
  const guid = extended && String.fromCharCode(...extended.body.subarray(EXTENDED_HEADER.length, EXTENDED_HEADER.length + 32));
  // The packet names its continuation. When it is damaged, the new one does.
  const packet = guid && /^[\dA-F]{32}$/i.test(guid) && !mergeXmp(old, details).includes(guid)
    ? `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmpNote="http://ns.adobe.com/xmp/note/" xmpNote:HasExtendedXMP="${guid}"/></rdf:RDF>` : old;
  const stored = storedPixels(pixels, block), xmp = newXmp(packet, details, stored, limit) ?? all.find(isXmp)?.body.subarray(XMP_HEADER.length);

  const photoshop = head.filter(isPhotoshop), resources = photoshop.length ? newPhotoshop(photoshop) : undefined;
  const rest = head.filter(segment => !isFirst(segment) && segment !== source && !isXmp(segment) && !(isExif(segment) && !exifBlock(segment.body)));
  const parts: (Uint8Array | Segment)[] = [picture.subarray(0, 2), ...head.filter(isFirst)];
  if (exif) parts.push(jpegSegment(0xe1, latin(EXIF_HEADER), exif));
  parts.push(...goesOn);
  if (xmp) parts.push(jpegSegment(0xe1, latin(XMP_HEADER), xmp));
  for (const segment of rest) {
    if (!resources || !isPhotoshop(segment)) parts.push(segment);
    else if (segment === photoshop[0]) for (let at = 0, size = MOST_IN_SEGMENT - PHOTOSHOP_HEADER.length; at < resources.length; at += size) parts.push(jpegSegment(0xed, latin(PHOTOSHOP_HEADER), resources.subarray(at, at + size)));
  }
  const lengthOf = (part: Uint8Array | Segment) => (part instanceof Uint8Array ? part : part.bytes).length;
  const pictureMoved = parts.reduce((length, part) => length + lengthOf(part), 0) - found.picture;
  let at = 0;
  const written = parts.map(part => {
    const start = at;
    at += lengthOf(part);
    return part instanceof Uint8Array ? part : isPictureList(part) ? newPictureList(part, start - part.start, pictureMoved) : part.bytes;
  });
  return joined(...written, picture.subarray(found.picture));
};

// ---- PNG

const CRC = Uint32Array.from({ length: 256 }, (_, value) => { for (let bit = 8; bit--;) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1; return value; });
const checksum = (bytes: Uint8Array) => { let value = 0xffffffff; for (const byte of bytes) value = CRC[(value ^ byte) & 255] ^ value >>> 8; return ~value >>> 0; };
const pngChunk = (type: string, body: Uint8Array) => { const named = joined(latin(type), body); return joined(bigBytes(body.length, 4), named, bigBytes(checksum(named), 4)); };

const writePng = (picture: Uint8Array, details: Given, pixels: { width: number; height: number } | undefined) => {
  const chunks: { type: string; body: Uint8Array; bytes: Uint8Array }[] = [];
  let at = 8;
  while (chunks.at(-1)?.type !== 'IEND') {
    const end = at + 12 + big(picture, at, 4);
    if (end > picture.length) return null;
    chunks.push({ type: String.fromCharCode(...picture.subarray(at + 4, at + 8)), body: picture.subarray(at + 8, end - 4), bytes: picture.subarray(at, end) });
    at = end;
  }
  if (chunks[0].type !== 'IHDR') return null;
  const isXmp = ({ type, body }: typeof chunks[0]) => type === 'iTXt' && startsWith(body, PNG_XMP);
  // PNG's own texts, under names in English.
  const outdated = [...details.title ? ['Title'] : [], ...details.comment ? ['Description', 'Comment'] : [], ...details.author ? ['Author'] : []].map(name => `${name}\0`);
  const isOutdated = ({ type, body }: typeof chunks[0]) => ['tEXt', 'zTXt', 'iTXt'].includes(type) && outdated.some(name => startsWith(body, name));

  const block = chunks.filter(({ type }) => type === 'eXIf').map(({ body }) => exifBlock(body)).find(Boolean) ?? null;
  const packet = chunks.find(chunk => isXmp(chunk) && chunk.body[PNG_XMP.length] === 0)?.body, language = packet ? packet.indexOf(0, PNG_XMP.length + 2) : -1, keyword = language < 0 ? -1 : packet!.indexOf(0, language + 1);
  const exif = newExif(block, details), xmp = newXmp(keyword < 0 ? null : packetText(packet!.subarray(keyword + 1)), details, storedPixels(pixels, block));
  const [header, ...others] = chunks.filter(chunk => chunk.type !== 'eXIf' && !isXmp(chunk) && !isOutdated(chunk));
  return joined(picture.subarray(0, 8), header.bytes, ...exif ? [pngChunk('eXIf', exif)] : [], ...xmp ? [pngChunk('iTXt', joined(latin(`${PNG_XMP}\0\0\0\0`), xmp))] : [], ...others.map(({ bytes }) => bytes), picture.subarray(at));
};

// ---- WebP

const WEBP_ALPHA = 0x10, WEBP_EXIF = 0x08, WEBP_XMP = 0x04;
const webpChunk = (type: string, body: Uint8Array) => joined(latin(type), smallBytes(body.length, 4), body, new Uint8Array(body.length % 2));

const writeWebp = (picture: Uint8Array, details: Given, pixels: { width: number; height: number } | undefined) => {
  const end = 8 + small(picture, 4, 4), chunks: { type: string; body: Uint8Array; bytes: Uint8Array }[] = [];
  if (end > picture.length) return null;
  for (let at = 12; at + 8 <= end;) {
    const length = small(picture, at + 4, 4), next = at + 8 + length;
    if (next > end) return null;
    chunks.push({ type: String.fromCharCode(...picture.subarray(at, at + 4)), body: picture.subarray(at + 8, next), bytes: picture.subarray(at, Math.min(end, next + length % 2)) });
    at = next + length % 2;
  }
  if (!pixels || !chunks.some(({ type }) => ['VP8 ', 'VP8L', 'ANMF'].includes(type))) return null;
  const isExif = ({ type }: typeof chunks[0]) => type === 'EXIF', isXmp = ({ type }: typeof chunks[0]) => type === 'XMP ';
  const block = chunks.filter(isExif).map(({ body }) => exifBlock(body)).find(Boolean) ?? null;
  const exif = newExif(block, details), xmp = newXmp(packetText(chunks.find(isXmp)?.body), details, storedPixels(pixels, null)); // browsers do not turn a WebP by its EXIF

  // The simple form, which is nothing but a picture, has no place for details.
  const [first] = chunks, extended = first.type === 'VP8X' && first.body.length >= 10 ? new Uint8Array(first.body) : joined(new Uint8Array(4), smallBytes(pixels.width - 1, 3), smallBytes(pixels.height - 1, 3));
  if (first.type === 'VP8L' && first.body[4] & 0x10) extended[0] |= WEBP_ALPHA;
  extended[0] = extended[0] & ~(WEBP_EXIF | WEBP_XMP) | (exif ? WEBP_EXIF : 0) | (xmp ? WEBP_XMP : 0);
  const others = chunks.filter(chunk => chunk.type !== 'VP8X' && !isExif(chunk) && !isXmp(chunk)).map(({ bytes }) => bytes.length % 2 ? joined(bytes, new Uint8Array(1)) : bytes);
  const body = joined(latin('WEBP'), webpChunk('VP8X', extended), ...others, ...exif ? [webpChunk('EXIF', exif)] : [], ...xmp ? [webpChunk('XMP ', xmp)] : []);
  return joined(latin('RIFF'), smallBytes(body.length, 4), body, picture.subarray(end));
};

/** The picture's own texts when they say more than the details do. After a first download they are the same. */
const textsBeyond = (own: NonNullable<DownloadDetails['imported']>, { title, comment, keywords }: DownloadDetails) => {
  const says = (text: string | undefined, other = '') => cleanText(text).startsWith(other.replace(/…$/, '').trimEnd()), known = new Set(keywords.map(cleanText));
  return says(title, own.title) && says(comment, own.comment) && own.keywords!.every(keyword => known.has(keyword)) ? undefined : own;
};

/** The picture with these details, or null for another format or a file that it cannot write to. Never throws. */
export const writeMetadata = (picture: Uint8Array, details: DownloadDetails): Uint8Array | null => {
  try {
    const write = startsWith(picture, '\xff\xd8\xff') ? writeJpeg : startsWith(picture, '\x89PNG\r\n\x1a\n') ? writePng : startsWith(picture, 'RIFF') && startsWith(picture, 'WEBP', 8) ? writeWebp : undefined;
    if (!write) return null;
    // Author and subject come only from files. When the app does not know them, those of the stored picture stay, wherever they stand.
    const { title, comment, keywords, author, subject, pixels } = readFileMetadata(picture), own = { title, comment, keywords };
    const given: Given = { ...details, author: details.author || author, subject: details.subject || subject };
    if (!details.imported) {
      const written = (text?: string) => text && !isDeviceText(text) ? text : undefined;
      Object.assign(given, { title: details.title || written(title), comment: details.comment || written(comment), ownTexts: textsBeyond(own, details) });
    }
    return write(picture, given, pixels);
  } catch { return null; }
};
