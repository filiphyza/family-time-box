import type { DownloadDetails } from './downloadDetails';
import { entryNumber, readExif, type ExifBlock } from './exif';
import { big, EXIF_HEADER, PHOTOSHOP_HEADER, PNG_XMP, readFileMetadata, small, startsWith, XMP_HEADER } from './fileMetadata';
import { isDeviceText, keywordParts } from './fileDetails';
import { appendExif, cleanText, holdsMainDirectory, shortened, turnedExif, withoutOutdated, type Written } from './writeExif';
import { FTB, mergeXmp, turnedXmp, withoutOldXmp, type StoredPixels } from './writeXmp';
import { readXmp } from './xmp';

/** Writes details into a JPEG, PNG or WebP, or carries those of a picture over to its turned copy. The picture data stays the same, byte for byte. */

const latin = (text: string) => Uint8Array.from(text, letter => letter.charCodeAt(0));
const joined = (...parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};
const bigBytes = (value: number, length: number) => Uint8Array.from({ length }, (_, index) => value / 256 ** (length - 1 - index) & 255);
const smallBytes = (value: number, length: number) => bigBytes(value, length).reverse();

const JPEG = '\xff\xd8\xff', PNG = '\x89PNG\r\n\x1a\n', isWebp = (bytes: Uint8Array) => startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8);
const exifBlock = (bytes: Uint8Array) => readExif(startsWith(bytes, EXIF_HEADER) ? bytes.subarray(EXIF_HEADER.length) : bytes);

/** `ownTexts`: what the picture says itself, for photos whose file details the app does not have. */
type Given = Written & { ownTexts?: DownloadDetails['imported'] };
const NOTHING: DownloadDetails = { keywords: [], people: [], faces: [], enhanced: false };

/** What may be shortened when a packet is too long, in this order, and how much of it is always left. */
const LONG_TEXTS: { least: number; length: (details: DownloadDetails) => number; cut: (details: Written, length: number) => Written }[] = [
  { least: 500, length: ({ comment = '' }) => comment.length, cut: (details, length) => ({ ...details, comment: shortened(details.comment ?? '', length) }) },
  { least: 0, length: ({ imported }) => imported?.comment?.length ?? 0, cut: (details, length) => ({ ...details, imported: { ...details.imported, comment: shortened(details.imported?.comment ?? '', length) } }) },
  { least: 0, length: ({ imported }) => imported?.keywords?.length ?? 0, cut: (details, length) => ({ ...details, imported: { ...details.imported, keywords: [...details.imported?.keywords?.slice(0, length) ?? [], '…'] } }) },
  { least: 0, length: ({ imported }) => imported?.title?.length ?? 0, cut: (details, length) => ({ ...details, imported: { ...details.imported, title: shortened(details.imported?.title ?? '', length) } }) },
];
/** null: there is no room for them, however short they are. */
const newXmp = (packet: string | null, { ownTexts, ...given }: Given, pixels?: StoredPixels, limit = Infinity): Uint8Array | null => {
  // An earlier download may have kept the first import already; the picture's own texts are then the app's.
  const before = given.imported ? '' : mergeXmp(packet, NOTHING), kept = before.includes(FTB) ? readXmp(before) : undefined;
  const keptTexts = kept && { title: kept.get('ftb:ImportedTitle')?.[0], comment: kept.get('ftb:ImportedComment')?.[0], keywords: kept.get('ftb:ImportedKeywords') };
  const imported = given.imported ?? (keptTexts || ownTexts);
  // Under another prefix they are not read, but stay as they are.
  const details = imported && Object.values(imported).some(Boolean) ? { ...given, imported } : given;
  const written = (shorter: Written) => { const bytes = new TextEncoder().encode(mergeXmp(packet, shorter, pixels)); return bytes.length <= limit ? bytes : undefined; };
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
  return found ?? null;
};
const packetText = (bytes?: Uint8Array) => bytes ? new TextDecoder().decode(bytes).replace(/\0+$/, '') : null;

const storedPixels = (pixels: { width: number; height: number } | undefined, block: ExifBlock | null): StoredPixels | undefined =>
  pixels && { ...pixels, orientation: (block && entryNumber(block, block.main.get(0x0112))) ?? 1 };

// ---- JPEG

const MOST_IN_SEGMENT = 65_533, EXTENDED_HEADER = 'http://ns.adobe.com/xmp/extension/\0', MPF_HEADER = 'MPF\0';
interface Segment { marker: number; start: number; body: Uint8Array; bytes: Uint8Array }

/** The segments before the first one that belongs to the picture, where that starts, and the later ones. Not `whole`: the file is cut off or no JPEG. */
const jpegSegments = (bytes: Uint8Array) => {
  const head: Segment[] = [], later: Segment[] = [];
  let picture = 0, scans = 0;
  const found = (whole: boolean) => ({ head, later, picture, whole });
  for (let at = 2; ;) {
    const start = at;
    while (bytes[at] === 0xff) at++; // filling
    if (at === start || at >= bytes.length) { // rubbish between two segments, which programs skip
      picture ||= start;
      at = bytes.indexOf(0xff, at);
      if (at < 0) return found(false);
      continue;
    }
    const marker = bytes[at++];
    if (marker === 0xd9) return found(scans > 0);
    if (marker === 0 || marker === 1 || marker >= 0xd0 && marker <= 0xd8) { picture ||= start; continue; }
    const length = big(bytes, at, 2), end = at + length;
    if (length < 2 || end > bytes.length) return found(false);
    const isMetadata = marker >= 0xe0 && marker <= 0xef || marker === 0xfe, segment = { marker, start, body: bytes.subarray(at + 2, end), bytes: bytes.subarray(start, end) };
    if (!isMetadata) picture ||= start;
    if (isMetadata && !scans) (picture ? later : head).push(segment);
    at = end;
    if (marker !== 0xda) continue;
    scans++;
    for (;;) { // the picture data ends at the next real marker
      at = bytes.indexOf(0xff, at);
      if (at < 0 || at + 1 >= bytes.length) return found(false);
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
/** Photoshop's resources, which may go on in the next segment. `start`: a resource without its length and value; `rest`: what is none. */
const photoshopResources = (segments: Segment[]) => {
  const parts = segments.map(({ body }) => body.subarray(PHOTOSHOP_HEADER.length));
  // Some programs leave out the filling of the last resource.
  const bytes = joined(...parts.flatMap((part, index) => part.length % 2 && parts[index + 1] && startsWith(parts[index + 1], '8BIM') ? [part, new Uint8Array(1)] : [part]));
  const found: { id: number; start: Uint8Array; value: Uint8Array; bytes: Uint8Array }[] = [];
  let at = 0;
  while (at + 12 <= bytes.length && startsWith(bytes, '8BIM', at)) {
    const name = bytes[at + 6] + 1, start = at + 6 + name + name % 2 + 4, length = big(bytes, start - 4, 4), end = Math.min(bytes.length, start + length + length % 2);
    if (start + length > bytes.length) break;
    found.push({ id: big(bytes, at + 4, 2), start: bytes.subarray(at, start - 4), value: bytes.subarray(start, start + length), bytes: bytes.subarray(at, end) });
    at = end;
  }
  return { found, rest: bytes.subarray(at) };
};
const IPTC = 0x0404, IPTC_CHECKSUM = 0x0425;
const photoshopResource = (start: Uint8Array, value: Uint8Array) => joined(start, bigBytes(value.length, 4), value, new Uint8Array(value.length % 2));
/** The resources without those texts, or undefined when they hold none. */
const newPhotoshop = (segments: Segment[]): Uint8Array | undefined => {
  const { found, rest } = photoshopResources(segments), kept: Uint8Array[] = [];
  let changed = false;
  for (const { id, start, value, bytes } of found) {
    const records = id === IPTC ? withoutIptcTexts(value) : value;
    if (records.length !== value.length) {
      changed = true;
      if (records.length) kept.push(photoshopResource(start, records));
    } else if (id !== IPTC_CHECKSUM) kept.push(bytes);
  }
  return changed ? joined(...kept, rest) : undefined;
};
const photoshopSegments = (resources: Uint8Array) => {
  const size = MOST_IN_SEGMENT - PHOTOSHOP_HEADER.length;
  return Array.from({ length: Math.ceil(resources.length / size) }, (_, part) => jpegSegment(0xed, latin(PHOTOSHOP_HEADER), resources.subarray(part * size, (part + 1) * size)));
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

const isPart = (marker: number, header: string) => (segment: Segment) => segment.marker === marker && startsWith(segment.body, header);
const isExif = isPart(0xe1, EXIF_HEADER), isXmp = isPart(0xe1, XMP_HEADER), isExtended = isPart(0xe1, EXTENDED_HEADER);
const isPhotoshop = isPart(0xed, PHOTOSHOP_HEADER), isPictureList = isPart(0xe2, MPF_HEADER);
const isJfif = (segment: Segment) => isPart(0xe0, 'JFIF\0')(segment) || isPart(0xe0, 'JFXX\0')(segment);

/**
 * EXIF blocks that can be read. One of more than 64 kB goes on in the next segments, so these are read as one. But browsers read
 * only the first: with a directory beyond it, an orientation that they do not know would begin to count.
 */
const exifParts = (all: Segment[]) => {
  const parts: Segment[][] = [], content = ({ body }: Segment) => body.subarray(EXIF_HEADER.length);
  for (const segment of all.filter(isExif)) {
    const before = parts.at(-1)?.at(-1), isStart = ['II*\0', 'MM\0*'].some(header => startsWith(content(segment), header));
    if (isStart) parts.push([segment]);
    else if (before && before.start + before.bytes.length === segment.start && holdsMainDirectory(content(parts.at(-1)![0]))) parts.at(-1)!.push(segment);
  }
  return parts.flatMap(segments => { const block = readExif(joined(...segments.map(content))); return block ? [{ segments, block }] : []; });
};
/** The block without outdated texts, in segments as long as before. */
const cleanedExif = ({ segments, block }: ReturnType<typeof exifParts>[0], details: DownloadDetails) => {
  const bytes = withoutOutdated(block, details);
  let at = 0;
  return segments.map(({ body }) => jpegSegment(0xe1, latin(EXIF_HEADER), bytes.subarray(at, at += body.length - EXIF_HEADER.length)));
};

/** A packet names its continuation. When it is damaged, a new one has to. */
const withContinuation = (packet: string | null, extended?: Segment) => {
  const guid = extended && String.fromCharCode(...extended.body.subarray(EXTENDED_HEADER.length, EXTENDED_HEADER.length + 32));
  if (!guid || !/^[\dA-F]{32}$/i.test(guid) || mergeXmp(packet, NOTHING).includes(guid)) return packet;
  const description = `<rdf:Description rdf:about="" xmlns:xmpNote="http://ns.adobe.com/xmp/note/" xmpNote:HasExtendedXMP="${guid}"/>`;
  return `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${description}</rdf:RDF>`;
};

const writeJpeg = (picture: Uint8Array, details: Given, pixels: { width: number; height: number } | undefined) => {
  const { head, later, whole } = jpegSegments(picture), all = [...head, ...later];
  if (!whole) return null;
  const first: Uint8Array[] = head.filter(isJfif).map(({ bytes }) => bytes);
  /** What stands in the place of an old segment; the others stay. */
  const instead = new Map<Segment, Uint8Array[]>([...head.filter(isJfif), ...all.filter(isExif), ...all.filter(isXmp)].map(segment => [segment, []]));

  const [source, ...others] = exifParts(all), exif = appendExif(source?.block ?? null, details, MOST_IN_SEGMENT - EXIF_HEADER.length);
  if (exif) first.push(jpegSegment(0xe1, latin(EXIF_HEADER), exif));
  else if (source) first.push(...cleanedExif(source, details));
  for (const other of others) cleanedExif(other, details).forEach((bytes, index) => instead.set(other.segments[index], [bytes]));

  const limit = MOST_IN_SEGMENT - XMP_HEADER.length, [main, ...further] = all.filter(isXmp);
  const xmpSegments = (bytes?: Uint8Array | null) => bytes ? [jpegSegment(0xe1, latin(XMP_HEADER), bytes)] : [];
  const cleaned = (segment: Segment) => {
    const old = segment.body.subarray(XMP_HEADER.length), packet = withoutOldXmp(packetText(old)!, details), bytes = packet && new TextEncoder().encode(packet);
    return xmpSegments(bytes && bytes.length > limit ? old : bytes);
  };
  const packet = withContinuation(packetText(main?.body.subarray(XMP_HEADER.length)), all.find(isExtended));
  const xmp = newXmp(packet, details, storedPixels(pixels, source?.block ?? null), limit);
  if (!exif && !xmp) return null; // no room for a single text
  first.push(...xmp ? xmpSegments(xmp) : main ? cleaned(main) : []);
  for (const segment of further) instead.set(segment, cleaned(segment));

  const photoshop = all.filter(isPhotoshop), resources = newPhotoshop(photoshop);
  if (resources) photoshop.forEach((segment, index) => instead.set(segment, index ? [] : photoshopSegments(resources)));

  // Everything between the changed segments is copied as it is.
  const parts: (Uint8Array | Segment)[] = [picture.subarray(0, 2), ...first];
  let copied = 2;
  for (const segment of all) {
    const bytes = isPictureList(segment) ? [segment] : instead.get(segment);
    if (!bytes) continue;
    parts.push(picture.subarray(copied, segment.start), ...bytes);
    copied = segment.start + segment.bytes.length;
  }
  parts.push(picture.subarray(copied));
  const lengthOf = (part: Uint8Array | Segment) => (part instanceof Uint8Array ? part : part.bytes).length;
  const moved = parts.reduce((length, part) => length + lengthOf(part), 0) - picture.length;
  let at = 0;
  return joined(...parts.map(part => {
    const start = at;
    at += lengthOf(part);
    return part instanceof Uint8Array ? part : newPictureList(part, start - part.start, moved);
  }));
};

// ---- PNG

const CRC = Uint32Array.from({ length: 256 }, (_, value) => { for (let bit = 8; bit--;) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1; return value; });
const checksum = (bytes: Uint8Array) => { let value = 0xffffffff; for (const byte of bytes) value = CRC[(value ^ byte) & 255] ^ value >>> 8; return ~value >>> 0; };
const pngChunk = (type: string, body: Uint8Array) => { const named = joined(latin(type), body); return joined(bigBytes(body.length, 4), named, bigBytes(checksum(named), 4)); };

interface Chunk { type: string; body: Uint8Array; bytes: Uint8Array }
/** The parts of a PNG, and where the last whole one ends. */
const pngChunks = (picture: Uint8Array) => {
  const chunks: Chunk[] = [];
  let at = 8;
  while (chunks.at(-1)?.type !== 'IEND') {
    const end = at + 12 + big(picture, at, 4);
    if (end > picture.length) break;
    chunks.push({ type: String.fromCharCode(...picture.subarray(at + 4, at + 8)), body: picture.subarray(at + 8, end - 4), bytes: picture.subarray(at, end) });
    at = end;
  }
  return { chunks, end: at };
};
const isPngXmp = ({ type, body }: Chunk) => type === 'iTXt' && startsWith(body, PNG_XMP), isPngText = ({ type }: Chunk) => ['tEXt', 'zTXt', 'iTXt'].includes(type);
const pngXmp = (chunks: Chunk[]) => {
  // Compressed XMP, which XMP does not allow, cannot be read here and is replaced.
  const old = chunks.find(chunk => isPngXmp(chunk) && chunk.body[PNG_XMP.length] === 0)?.body;
  const language = old ? old.indexOf(0, PNG_XMP.length + 2) : -1, keyword = language < 0 ? -1 : old!.indexOf(0, language + 1);
  return keyword < 0 ? null : packetText(old!.subarray(keyword + 1));
};
const pngXmpChunk = (packet: Uint8Array) => pngChunk('iTXt', joined(latin(`${PNG_XMP}\0\0\0\0`), packet));

const writePng = (picture: Uint8Array, details: Given, pixels: { width: number; height: number } | undefined) => {
  const { chunks, end } = pngChunks(picture);
  if (chunks[0]?.type !== 'IHDR' || chunks.at(-1)!.type !== 'IEND') return null;
  // PNG's own texts, under names in English.
  const outdated = [...details.title ? ['Title'] : [], ...details.comment ? ['Description', 'Comment'] : [], ...details.author ? ['Author'] : []].map(name => `${name}\0`);
  const isOutdated = (chunk: Chunk) => isPngText(chunk) && outdated.some(name => startsWith(chunk.body, name));

  const oldExif = chunks.find(({ type, body }) => type === 'eXIf' && exifBlock(body)), block = oldExif ? exifBlock(oldExif.body) : null;
  // Browsers turn a picture only by an EXIF part before it, so a later one stays there.
  const late = oldExif && chunks.indexOf(oldExif) > chunks.findIndex(({ type }) => type === 'IDAT') ? oldExif : undefined;
  const exif = appendExif(block, details, Infinity)!, xmp = newXmp(pngXmp(chunks), details, storedPixels(pixels, late ? null : block))!;
  const newChunk = pngChunk('eXIf', exif), [header, ...others] = chunks.filter(chunk => chunk === late || chunk.type !== 'eXIf' && !isPngXmp(chunk) && !isOutdated(chunk));
  return joined(
    picture.subarray(0, 8), header.bytes, ...late ? [] : [newChunk], pngXmpChunk(xmp),
    ...others.map(chunk => chunk === late ? newChunk : chunk.bytes), picture.subarray(end),
  );
};

// ---- WebP

const WEBP_ALPHA = 0x10, WEBP_EXIF = 0x08, WEBP_XMP = 0x04;
const webpChunk = (type: string, body: Uint8Array) => joined(latin(type), smallBytes(body.length, 4), body, new Uint8Array(body.length % 2));

/** The parts of a WebP. Not `whole`: it is cut off. */
const webpChunks = (picture: Uint8Array) => {
  const end = 8 + small(picture, 4, 4), last = Math.min(end, picture.length), chunks: Chunk[] = [];
  for (let at = 12; at + 8 <= last;) {
    const length = small(picture, at + 4, 4), next = at + 8 + length;
    if (next > last) return { chunks, end, whole: false };
    chunks.push({ type: String.fromCharCode(...picture.subarray(at, at + 4)), body: picture.subarray(at + 8, next), bytes: picture.subarray(at, Math.min(end, next + length % 2)) });
    at = next + length % 2;
  }
  return { chunks, end, whole: end <= picture.length };
};
const isWebpExif = ({ type }: Chunk) => type === 'EXIF', isWebpXmp = ({ type }: Chunk) => type === 'XMP ';

const writeWebp = (picture: Uint8Array, details: Given, pixels: { width: number; height: number } | undefined) => {
  const { chunks, end, whole } = webpChunks(picture);
  if (!whole || !pixels || !chunks.some(({ type }) => ['VP8 ', 'VP8L', 'ANMF'].includes(type))) return null;
  const block = chunks.filter(isWebpExif).map(({ body }) => exifBlock(body)).find(Boolean) ?? null;
  const exif = appendExif(block, details, Infinity), xmp = newXmp(packetText(chunks.find(isWebpXmp)?.body), details, storedPixels(pixels, null)); // browsers do not turn a WebP by its EXIF

  // The simple form, which is nothing but a picture, has no place for details.
  const [first] = chunks, extended = first.type === 'VP8X' && first.body.length >= 10 ? new Uint8Array(first.body) : joined(new Uint8Array(4), smallBytes(pixels.width - 1, 3), smallBytes(pixels.height - 1, 3));
  if (first.type === 'VP8L' && first.body[4] & 0x10) extended[0] |= WEBP_ALPHA;
  extended[0] = extended[0] & ~(WEBP_EXIF | WEBP_XMP) | (exif ? WEBP_EXIF : 0) | (xmp ? WEBP_XMP : 0);
  const others = chunks.filter(chunk => chunk.type !== 'VP8X' && !isWebpExif(chunk) && !isWebpXmp(chunk)).map(({ bytes }) => bytes.length % 2 ? joined(bytes, new Uint8Array(1)) : bytes);
  const body = joined(latin('WEBP'), webpChunk('VP8X', extended), ...others, ...exif ? [webpChunk('EXIF', exif)] : [], ...xmp ? [webpChunk('XMP ', xmp)] : []);
  return joined(latin('RIFF'), smallBytes(body.length, 4), body, picture.subarray(end));
};

// ---- A turned picture

const HIDDEN = ['exif', 'APP1', 'xmp', 'icc', 'icm', '8bim'];
/** What a turned picture gets from the one it was made of. Colour profiles, lists of further pictures and everything unknown stay behind. */
interface Carried { blocks: ExifBlock[]; packets: (string | null)[]; photoshop?: Segment[]; comments?: Uint8Array[]; density?: Uint8Array; texts?: Chunk[]; perMetre?: Uint8Array }
const carriedFrom = (picture: Uint8Array): Carried | undefined => {
  const blocksOf = (chunks: Chunk[]) => chunks.flatMap(({ body }) => exifBlock(body) ?? []);
  if (startsWith(picture, JPEG)) {
    const { head, later } = jpegSegments(picture), all = [...head, ...later], density = head.find(isPart(0xe0, 'JFIF\0'))?.body.subarray(7, 12);
    return {
      blocks: exifParts(all).map(({ block }) => block), packets: all.filter(isXmp).map(({ body }) => packetText(body.subarray(XMP_HEADER.length))),
      photoshop: all.filter(isPhotoshop), comments: all.filter(({ marker }) => marker === 0xfe).map(({ bytes }) => bytes), density: density?.[0] ? density : undefined,
    };
  }
  if (startsWith(picture, PNG)) {
    const { chunks } = pngChunks(picture);
    return {
      blocks: blocksOf(chunks.filter(({ type }) => type === 'eXIf')), packets: [pngXmp(chunks)], perMetre: chunks.find(({ type, body }) => type === 'pHYs' && body.length === 9)?.body,
      // Some programs hide EXIF or XMP, with the orientation, a colour profile or an old preview in a text.
      texts: chunks.filter(chunk => isPngText(chunk) && !isPngXmp(chunk) && !HIDDEN.some(name => startsWith(chunk.body, `Raw profile type ${name}\0`))),
    };
  }
  if (!isWebp(picture)) return undefined;
  const { chunks } = webpChunks(picture);
  return { blocks: blocksOf(chunks.filter(isWebpExif)), packets: [packetText(chunks.find(isWebpXmp)?.body)] };
};
/** Two numbers of the same length at the start change places. */
const swapped = (bytes: Uint8Array, length: number) => joined(bytes.subarray(length, 2 * length), bytes.subarray(0, length), bytes.subarray(2 * length));
/** The result, or undefined when a damaged part cannot be dealt with: the others are still carried. */
const attempt = <T>(work: () => T): T | undefined => { try { return work(); } catch { return undefined; } };

// IPTC and its checksum, the resolution, and a mark and an address for the copyright. Others are previews or places in the old picture.
const RESOLUTION = 0x03ed, CARRIED_RESOURCES = [IPTC, IPTC_CHECKSUM, RESOLUTION, 0x040a, 0x040b];
const carriedPhotoshop = (segments: Segment[], sideways: boolean) => joined(...photoshopResources(segments).found.filter(({ id }) => CARRIED_RESOURCES.includes(id))
  .map(({ id, start, value }) => photoshopResource(start, id === RESOLUTION && sideways && value.length === 16 ? swapped(value, 8) : value)));
/** A block in as many segments as it needs. None when programs could not read its main directory from the first. */
const carriedExif = (block: Uint8Array) => {
  const size = MOST_IN_SEGMENT - EXIF_HEADER.length, count = Math.ceil(block.length / size);
  return count > 1 && !holdsMainDirectory(block.subarray(0, size)) ? [] : Array.from({ length: count }, (_, part) => jpegSegment(0xe1, latin(EXIF_HEADER), block.subarray(part * size, (part + 1) * size)));
};

/**
 * `to`, which a canvas made of `from` by turning it, with the metadata of `from`. `size`: of the new picture.
 * Never throws: what is damaged stays behind, and on any problem the answer is `to` itself.
 */
export const carryMetadata = (from: Uint8Array, to: Uint8Array, size: { width: number; height: number }): Uint8Array => {
  try {
    const carried = carriedFrom(from);
    if (!carried) return to;
    const { pixels, dpi } = readFileMetadata(from), sideways = size.width !== size.height && pixels?.width === size.height && pixels.height === size.width;
    const mostXmp = startsWith(to, PNG) ? Infinity : MOST_IN_SEGMENT - XMP_HEADER.length;
    const blocks = carried.blocks.flatMap(block => attempt(() => turnedExif(block, size, sideways)) ?? []);
    const packets = carried.packets.flatMap(packet => { const turned = packet && attempt(() => turnedXmp(packet, size, sideways, mostXmp)); return turned ? new TextEncoder().encode(turned) : []; });

    if (startsWith(to, PNG)) {
      const { chunks, end } = pngChunks(to), { texts = [], perMetre } = carried, [header, ...others] = chunks;
      if (header?.type !== 'IHDR' || chunks.at(-1)!.type !== 'IEND') return to;
      const added = [
        ...perMetre ? [pngChunk('pHYs', sideways ? swapped(perMetre, 4) : perMetre)] : [], ...blocks.slice(0, 1).map(block => pngChunk('eXIf', block)),
        ...packets.slice(0, 1).map(pngXmpChunk), ...texts.map(({ type, body }) => pngChunk(type, body)),
      ];
      // Some browsers write such parts, too.
      const isReplaced = (chunk: Chunk) => chunk.type === 'pHYs' && perMetre || chunk.type === 'eXIf' && blocks.length || isPngXmp(chunk) && packets.length;
      return added.length ? joined(to.subarray(0, 8), header.bytes, ...added, ...others.filter(chunk => !isReplaced(chunk)).map(({ bytes }) => bytes), to.subarray(end)) : to;
    }
    if (!startsWith(to, JPEG)) return to;
    const { head, picture, whole } = jpegSegments(to);
    if (!whole) return to;
    const exif = blocks.flatMap(carriedExif), xmp = packets.map(packet => jpegSegment(0xe1, latin(XMP_HEADER), packet));
    const photoshop = attempt(() => photoshopSegments(carriedPhotoshop(carried.photoshop ?? [], sideways))) ?? [];
    const written = dpi && [dpi.x, dpi.y].map(Math.round), perInch = written?.every(value => value > 0 && value < 65_536) ? joined(new Uint8Array([1]), ...written.map(value => bigBytes(value, 2))) : undefined;
    const old = carried.density ?? perInch, density = old && sideways ? joined(old.subarray(0, 1), swapped(old.subarray(1), 2)) : old;
    const added = [...exif, ...xmp, ...photoshop, ...carried.comments ?? []];
    if (!added.length && !density) return to;
    const jfif = head.filter(isJfif).map(segment => {
      const bytes = new Uint8Array(segment.bytes);
      if (density && isPart(0xe0, 'JFIF\0')(segment)) bytes.set(density, bytes.length - segment.body.length + 7);
      return bytes;
    });
    const isReplaced = (segment: Segment) => isJfif(segment) || isExif(segment) && exif.length || isXmp(segment) && xmp.length || isPhotoshop(segment) && photoshop.length;
    return joined(to.subarray(0, 2), ...jfif, ...added, ...head.filter(segment => !isReplaced(segment)).map(({ bytes }) => bytes), to.subarray(picture));
  } catch { return to; }
};

/** The picture's own texts when they say more than the details do. After a first download they are the same. */
const textsBeyond = (own: NonNullable<DownloadDetails['imported']>, { title, comment, keywords }: DownloadDetails) => {
  const says = (text: string | undefined, other = '') => cleanText(text).startsWith(other.replace(/…$/, '').trimEnd()), known = new Set(keywords.map(cleanText));
  return says(title, own.title) && says(comment, own.comment) && own.keywords!.every(keyword => known.has(keyword)) ? undefined : own;
};

/** The picture with these details, or null for another format or a file that it cannot write to. Never throws. */
export const writeMetadata = (picture: Uint8Array, details: DownloadDetails): Uint8Array | null => {
  try {
    const write = startsWith(picture, JPEG) ? writeJpeg : startsWith(picture, PNG) ? writePng : isWebp(picture) ? writeWebp : undefined;
    if (!write) return null;
    // Author and subject come only from files. When the app does not know them, those of the stored picture stay, wherever they stand.
    const { title, comment, keywords, author, subject, pixels } = readFileMetadata(picture), own = { title, comment, keywords };
    const given: Given = { ...details, author: details.author || author, subject: details.subject || subject };
    if (!details.imported) {
      const written = (text?: string) => text && !isDeviceText(text) ? text : undefined, isNew = (keyword: string) => !details.keywords.some(other => other.toLowerCase() === keyword.toLowerCase());
      Object.assign(given, {
        title: details.title || written(title), comment: details.comment || written(comment), ownTexts: textsBeyond(own, details),
        keepsMark: !details.title && !details.comment && Boolean(written(title) || written(comment)),
        // Never its place, people, series and the like: the app may have corrected them.
        keywords: [...details.keywords, ...keywordParts(keywords).other.map(keyword => keyword.replace(/;/g, ',')).filter(isNew)],
      });
    }
    return write(picture, given, pixels);
  } catch { return null; }
};
