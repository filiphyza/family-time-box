/**
 * TIFF directories, as in a TIFF file and in the EXIF block of a JPEG, PNG or WebP, and the texts in them.
 * The file is not trusted: a value that does not lie inside the block is left out.
 */

/** Where a value stands. Offsets are relative to the TIFF header. */
export interface ExifEntry { tag: number; type: number; count: number; offset: number }
export interface ExifBlock {
  bytes: Uint8Array; littleEndian: boolean;
  main: Map<number, ExifEntry>; exif?: Map<number, ExifEntry>; gps?: Map<number, ExifEntry>;
  /** The directory after the main one (a JPEG's preview, a TIFF's next page), 0 when there is none. */
  next: number;
}

export const TYPE_SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export const readDirectory = (bytes: Uint8Array, littleEndian: boolean, start: number) => {
  if (start < 8 || start + 2 > bytes.length) return undefined;
  const view = viewOf(bytes), size = view.getUint16(start, littleEndian), end = start + 2 + size * 12;
  const entries = new Map<number, ExifEntry>();
  for (let at = start + 2; at < end && at + 12 <= bytes.length; at += 12) {
    const tag = view.getUint16(at, littleEndian), type = view.getUint16(at + 2, littleEndian), count = view.getUint32(at + 4, littleEndian);
    const length = (TYPE_SIZES[type] ?? 0) * count;
    const offset = length > 4 ? view.getUint32(at + 8, littleEndian) : at + 8;
    if (length && offset + length <= bytes.length && !entries.has(tag)) entries.set(tag, { tag, type, count, offset });
  }
  return { entries, next: end + 4 <= bytes.length ? view.getUint32(end, littleEndian) : 0 };
};

/** `bytes` start at the TIFF header. Only the first directory and its EXIF and GPS parts are read. */
export const readExif = (bytes: Uint8Array): ExifBlock | null => {
  if (bytes.length < 8 || bytes[0] !== bytes[1] || bytes[0] !== 0x49 && bytes[0] !== 0x4d) return null;
  const littleEndian = bytes[0] === 0x49, view = viewOf(bytes);
  if (view.getUint16(2, littleEndian) !== 42) return null;
  const start = view.getUint32(4, littleEndian), main = readDirectory(bytes, littleEndian, start);
  if (!main) return null;
  const block: ExifBlock = { bytes, littleEndian, main: main.entries, next: main.next === start || main.next >= bytes.length ? 0 : main.next };
  const part = (tag: number) => {
    const at = entryNumber(block, main.entries.get(tag));
    return at === undefined || at === start ? undefined : readDirectory(bytes, littleEndian, at)?.entries;
  };
  const exif = part(0x8769), gps = part(0x8825);
  if (exif) block.exif = exif;
  if (gps) block.gps = gps;
  return block;
};

export const entryBytes = (block: ExifBlock, entry: ExifEntry) => block.bytes.subarray(entry.offset, entry.offset + entry.count * TYPE_SIZES[entry.type]);

/** One number of a value: a byte, a whole number or a fraction without a sign. */
export const entryNumber = (block: ExifBlock, entry: ExifEntry | undefined, index = 0): number | undefined => {
  if (!entry || index >= entry.count) return undefined;
  const view = viewOf(block.bytes), at = entry.offset + index * TYPE_SIZES[entry.type];
  switch (entry.type) {
    case 1: return view.getUint8(at);
    case 3: return view.getUint16(at, block.littleEndian);
    case 4: case 13: return view.getUint32(at, block.littleEndian);
    case 5: {
      const bottom = view.getUint32(at + 4, block.littleEndian);
      return bottom ? view.getUint32(at, block.littleEndian) / bottom : undefined;
    }
  }
};

// Counted by hand: /\0+$/ takes quadratic time on long runs of zeros.
const clean = (text: string) => {
  let end = text.length;
  while (end && text.charCodeAt(end - 1) === 0) end--;
  return text.slice(0, end).trim();
};
// Kept, as a file may hold very many short texts.
const utf8 = new TextDecoder('utf-8'), strictUtf8 = new TextDecoder('utf-8', { fatal: true }), centralEuropean = new TextDecoder('windows-1250');
export const utf8Text = (bytes: Uint8Array) => clean(utf8.decode(bytes));
/** Texts that do not say their character set: UTF-8 when all are valid, otherwise Central European Windows. */
export const undeclaredTexts = (texts: Uint8Array[]) => {
  try { return texts.map(bytes => clean(strictUtf8.decode(bytes))); }
  catch { return texts.map(bytes => clean(centralEuropean.decode(bytes))); }
};
export const undeclaredText = (bytes: Uint8Array) => undeclaredTexts([bytes])[0];
export const utf16Text = (bytes: Uint8Array, bigEndian = false) => {
  const marked = bytes[0] === 0xfe && bytes[1] === 0xff ? true : bytes[0] === 0xff && bytes[1] === 0xfe ? false : bigEndian;
  return clean(new TextDecoder(marked ? 'utf-16be' : 'utf-16le').decode(bytes));
};

/** EXIF UserComment: eight bytes name the character set. */
export const userCommentText = (bytes: Uint8Array, eightBit = undeclaredText, bigEndian = mostlyBigEndian) => {
  const set = String.fromCharCode(...bytes.subarray(0, 8)), body = bytes.subarray(8);
  if (set.startsWith('ASCII')) return eightBit(body);
  return set.startsWith('UNICODE') ? utf16Text(body, bigEndian(body)) : '';
};
// The block's byte order does not tell: programs differ. In Latin text most upper bytes are 0.
const mostlyBigEndian = (bytes: Uint8Array) => {
  let balance = 0;
  for (let at = 0; at + 1 < bytes.length; at += 2) balance += Number(bytes[at] === 0) - Number(bytes[at + 1] === 0);
  return balance > 0;
};
