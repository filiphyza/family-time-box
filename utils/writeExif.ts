import type { DownloadDetails } from './downloadDetails';
import { TYPE_SIZES, entryBytes, entryNumber, readDirectory, readExif, undeclaredText, userCommentText, utf16Text, type ExifBlock, type ExifEntry } from './exif';

/**
 * Writes details into an EXIF block. A maker's own block holds offsets that nobody else can correct, so nothing old
 * moves: new directories come at the end, and the header points there.
 */

const TITLE = 0x9c9b, COMMENT = 0x9c9c, AUTHOR = 0x9c9d, KEYWORDS = 0x9c9e, SUBJECT = 0x9c9f, DESCRIPTION = 0x010e, ARTIST = 0x013b, SOFTWARE = 0x0131, MAKE = 0x010f, MODEL = 0x0110;
const EXIF = 0x8769, GPS = 0x8825, TAKEN = 0x9003, TIME_ZONE = 0x9011, SPLIT_SECOND = 0x9291, USER_COMMENT = 0x9286, PREVIEW = 0x0201, PREVIEW_LENGTH = 0x0202;
const UTF8 = 129; // a type of EXIF 3

/** Without what XML forbids: control characters and halves of a surrogate pair. EXIF gets the same text as XMP. */
export const cleanText = (text = '') => text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').trim();
/** The first letters of a text and "…", never half of a surrogate pair. */
export const shortened = (text: string, letters: number) => text.length <= letters ? text : `${text.slice(0, letters).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
export const isClaudesMark = (text: string) => /metadata by claude/i.test(text);

/** `keepsMark`: title and comment are the picture's own, so a mark that Claude wrote them stays true. */
export type Written = DownloadDetails & { keepsMark?: boolean };

/** An old row, which goes on pointing to its value, or a new value. That of a directory is only known when it is written. */
type Row = { tag: number; old: Uint8Array } | { tag: number; type: number; count: number; value: () => Uint8Array };
/** Where bytes begin and end. */
type Span = [from: number, to: number];
type Keep = (tag: number, entry: ExifEntry | undefined) => boolean;

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const row = (tag: number, type: number, value: Uint8Array, unit = 1): Row => ({ tag, type, count: value.length / unit, value: () => value });
const plainText = (tag: number, text: string) => row(tag, 2, new TextEncoder().encode(`${text}\0`));
const windowsText = (tag: number, text: string) => {
  const bytes = new Uint8Array(text.length * 2 + 2), view = viewOf(bytes);
  for (let at = 0; at < text.length; at++) view.setUint16(at * 2, text.charCodeAt(at), true);
  return row(tag, 1, bytes);
};
const numbers = (littleEndian: boolean, ...values: number[]) => {
  const bytes = new Uint8Array(values.length * 4), view = viewOf(bytes);
  values.forEach((value, index) => view.setUint32(index * 4, value, littleEndian));
  return bytes;
};

const directorySpan = ({ bytes, littleEndian }: ExifBlock, start: number): Span => [start, start + 2 + viewOf(bytes).getUint16(start, littleEndian) * 12 + 4];
const valueSpans = (block: ExifBlock, entries?: Map<number, ExifEntry>) => [...entries?.values() ?? []].map((entry): Span => [entry.offset, entry.offset + entryBytes(block, entry).length]);
/** The second directory with its values, and its preview. */
const secondDirectory = (block: ExifBlock) => {
  const entries = block.next ? readDirectory(block.bytes, block.littleEndian, block.next)?.entries : undefined;
  const from = entryNumber(block, entries?.get(PREVIEW)) ?? 0, preview: Span = [from, from + (entryNumber(block, entries?.get(PREVIEW_LENGTH)) ?? 0)];
  return { preview, spans: entries ? [directorySpan(block, block.next), ...valueSpans(block, entries), preview] : [] };
};
/** The bytes with zeros in the place of values that go: a removed name must not stay in the file. What is also something else stays. */
const withoutValues = ({ bytes }: ExifBlock, gone: Span[], used: Span[]) => {
  const left = new Uint8Array(bytes);
  for (const [from, to] of gone) left.fill(0, from, to);
  for (const [from, to] of used) if (from < bytes.length) left.set(bytes.subarray(from, to), from);
  return left;
};

/**
 * The rows that can be read and are kept. `ours`: from here on the bytes are written anew, so values there are copied.
 * `used` and `gone`: where the values of the kept rows and of the others stand.
 */
const oldRows = (block: ExifBlock, start: number, entries: Map<number, ExifEntry>, keep: Keep, ours = Infinity) => {
  const { bytes, littleEndian } = block, view = viewOf(bytes), size = view.getUint16(start, littleEndian), rows: Row[] = [], used: Span[] = [], gone: Span[] = [], seen = new Set<number>();
  for (let at = start + 2, left = size; left-- && at + 12 <= bytes.length; at += 12) {
    const tag = view.getUint16(at, littleEndian), type = view.getUint16(at + 2, littleEndian), entry = entries.get(tag);
    const isEntry = entry?.type === type && entry.count === view.getUint32(at + 4, littleEndian) && [at + 8, view.getUint32(at + 8, littleEndian)].includes(entry.offset);
    const isKnown = type > 0 && type < 14, length = (type === UTF8 ? 1 : TYPE_SIZES[type] ?? 8) * view.getUint32(at + 4, littleEndian), from = length > 4 ? view.getUint32(at + 8, littleEndian) : at + 8;
    // A value beyond the end would point into the new bytes. A type that is not known, as UTF-8 of EXIF 3, cannot be checked.
    if ((isKnown ? !isEntry : entry) || !keep(tag, entry) || isEntry && seen.has(tag)) {
      if ((isKnown || type === UTF8) && from >= 8 && from + length <= bytes.length) gone.push([from, from + length]);
      continue;
    }
    seen.add(tag);
    used.push([from, from + length]);
    rows.push(entry && entry.offset >= ours && entry.offset !== at + 8 ? { tag, type, count: entry.count, value: () => entryBytes(block, entry) } : { tag, old: bytes.subarray(at, at + 12) });
  }
  return { rows, used, gone, same: rows.length === size && start < ours };
};

/** What the main directory and the Exif directory keep beside these details. */
const kept = (block: ExifBlock, details: Written): Record<'main' | 'exif', Keep> => {
  const plain = (entry: ExifEntry) => undeclaredText(entryBytes(block, entry)), { taken, date } = details;
  const isOutdated = (entry?: ExifEntry) => {
    const text = entry ? plain(entry) : '';
    // Midnight only stands for a time that the app does not know.
    return taken ? text !== taken && !(taken.endsWith(' 00:00:00') && text.startsWith(taken.slice(0, 11))) : Boolean(date) && !text.startsWith(date!.replace(/-/g, ':'));
  };
  const outdated = isOutdated(block.exif?.get(TAKEN));
  return {
    main: (tag, entry) => {
      if ([TITLE, COMMENT, KEYWORDS, DESCRIPTION].includes(tag)) return false;
      if (tag === AUTHOR || tag === ARTIST) return !cleanText(details.author);
      if (tag === SUBJECT) return !cleanText(details.subject);
      return tag !== SOFTWARE || details.keepsMark || !entry || !isClaudesMark(plain(entry));
    },
    exif: (tag, entry) => {
      if ([TAKEN, TIME_ZONE, SPLIT_SECOND].includes(tag)) return !outdated;
      return tag !== USER_COMMENT || !entry || !userCommentText(entryBytes(block, entry));
    },
  };
};

const mainStart = ({ bytes, littleEndian }: ExifBlock) => viewOf(bytes).getUint32(4, littleEndian);
/** Whether these bytes hold the main directory to its last row. */
export const holdsMainDirectory = (bytes: Uint8Array) => {
  const block = readExif(bytes), start = block && mainStart(block);
  return Boolean(block && start) && start! + 2 + viewOf(bytes).getUint16(start!, block!.littleEndian) * 12 <= bytes.length;
};
const MARK = [0x46, 0x54, 0x42, 0x31]; // "FTB1", then the length of the whole block
/** Where an earlier download began to write; a second one takes that place again, so that the block does not grow. */
const oursStart = (block: ExifBlock) => {
  const start = mainStart(block) - 8;
  return start >= 8 && MARK.every((byte, index) => block.bytes[start + index] === byte) && viewOf(block.bytes).getUint32(start + 4, block.littleEndian) === block.bytes.length ? start : block.bytes.length;
};

const build = (block: ExifBlock, details: Written, comment: string) => {
  const { littleEndian, main, exif, gps } = block, ours = oursStart(block), keep = kept(block, details);
  const parts: Uint8Array[] = [], used = secondDirectory(block).spans, gone: Span[] = []; let length = 0;
  const add = (bytes: Uint8Array) => {
    const at = length;
    parts.push(bytes); length += bytes.length;
    if (length % 2) { parts.push(new Uint8Array(1)); length++; }
    return at;
  };
  const directory = (rows: Row[], next = 0) => {
    const bytes = new Uint8Array(2 + rows.length * 12 + 4), view = viewOf(bytes), start = add(bytes);
    view.setUint16(0, rows.length, littleEndian);
    [...rows].sort((a, b) => a.tag - b.tag).forEach((entry, index) => {
      const at = 2 + index * 12;
      if ('old' in entry) return bytes.set(entry.old, at);
      const value = entry.value();
      view.setUint16(at, entry.tag, littleEndian); view.setUint16(at + 2, entry.type, littleEndian); view.setUint32(at + 4, entry.count, littleEndian);
      if (value.length > 4) view.setUint32(at + 8, add(value), littleEndian); else bytes.set(value, at + 8);
    });
    view.setUint32(2 + rows.length * 12, next, littleEndian);
    return start;
  };
  /** The row of the Exif or GPS directory: the old one when nothing in it changes. */
  const part = (tag: number, entries: Map<number, ExifEntry> | undefined, keepIn: Keep, added: Row[]): Row[] => {
    const pointer = main.get(tag), found = entries && pointer ? oldRows(block, entryNumber(block, pointer)!, entries, keepIn, ours) : undefined;
    used.push(...found?.used ?? []); gone.push(...found?.gone ?? []);
    if (found?.same) used.push(directorySpan(block, entryNumber(block, pointer)!));
    if (!added.length && found?.same) return [row(tag, 4, numbers(littleEndian, entryNumber(block, pointer)!), 4)];
    const rows = [...found?.rows ?? [], ...added];
    return rows.length ? [{ tag, type: 4, count: 1, value: () => numbers(littleEndian, directory(rows)) }] : [];
  };

  const { taken, camera, gps: position } = details;
  const addedTime = taken && !(exif?.has(TAKEN) && keep.exif(TAKEN, exif.get(TAKEN))) ? [plainText(TAKEN, taken)] : [];
  const says = (tag: number) => { const entry = main.get(tag); return Boolean(entry && undeclaredText(entryBytes(block, entry))); };
  const addedCamera = camera && !says(MAKE) && !says(MODEL) ? camera : undefined;
  const addedPosition = position && ![1, 2, 3, 4].every(tag => gps?.has(tag)) ? position : undefined;
  const degrees = (value: number) => { // in 1/10000 of a second, about 3 mm
    const all = Math.round(Math.abs(value) * 36_000_000), minutes = Math.floor(all / 600_000);
    return numbers(littleEndian, Math.floor(minutes / 60), 1, minutes % 60, 1, all % 600_000, 10_000);
  };
  const [title, author, subject] = [details.title, details.author, details.subject].map(cleanText), keywords = details.keywords.map(cleanText).filter(Boolean).join(';');
  const isReplaced = (tag: number) => tag === EXIF || tag === GPS || Boolean(addedCamera) && (tag === MAKE || tag === MODEL);
  const old = oldRows(block, mainStart(block), main, (tag, entry) => !isReplaced(tag) && keep.main(tag, entry), ours);
  used.push(...old.used); gone.push(...old.gone);
  const rows = [
    ...old.rows,
    ...title ? [plainText(DESCRIPTION, title), windowsText(TITLE, title)] : [],
    ...comment ? [windowsText(COMMENT, comment)] : [],
    ...keywords ? [windowsText(KEYWORDS, keywords)] : [],
    ...author ? [plainText(ARTIST, author), windowsText(AUTHOR, author)] : [],
    ...subject ? [windowsText(SUBJECT, subject)] : [],
    ...addedCamera ? [plainText(MAKE, cleanText(addedCamera.make)), ...addedCamera.model ? [plainText(MODEL, cleanText(addedCamera.model))] : []] : [],
    ...part(EXIF, exif, keep.exif, addedTime),
    ...part(GPS, gps, tag => !addedPosition || tag < 1 || tag > 4, addedPosition ? [
      ...gps?.has(0) ? [] : [row(0, 1, new Uint8Array([2, 3, 0, 0]))], // the version of the form
      plainText(1, addedPosition.latitude < 0 ? 'S' : 'N'), row(2, 5, degrees(addedPosition.latitude), 8),
      plainText(3, addedPosition.longitude < 0 ? 'W' : 'E'), row(4, 5, degrees(addedPosition.longitude), 8),
    ] : []),
  ];

  add(withoutValues(block, gone, used).subarray(0, ours));
  const mark = new Uint8Array(8);
  mark.set(MARK);
  add(mark);
  const start = directory(rows, block.next), written = new Uint8Array(length);
  let at = 0;
  for (const bytes of parts) { written.set(bytes, at); at += bytes.length; }
  viewOf(written).setUint32(4, start, littleEndian);
  viewOf(written).setUint32(start - 4, length, littleEndian);
  return written;
};

// Little endian, with a main directory that has nothing in it.
const EMPTY = new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

/** At most `limit` bytes, for which the comment is shortened. null: it does not fit, even so. */
export const appendExif = (block: ExifBlock | null, details: Written, limit: number): Uint8Array | null => {
  const old = block ?? readExif(EMPTY)!, comment = cleanText(details.comment), written = build(old, details, comment);
  if (written.length <= limit) return written;
  const letters = comment.length - Math.ceil((written.length - limit) / 2) - 1;
  const shorter = letters > 0 ? build(old, details, shortened(comment, letters)) : written;
  return shorter.length <= limit ? shorter : null;
};

/** For a block with no room for new texts: only what contradicts the details goes, and every byte else keeps its place. */
export const withoutOutdated = (block: ExifBlock, details: Written): Uint8Array => {
  const keep = kept(block, details);
  const { title, comment, author, subject } = details, keywords = details.keywords.join(';');
  const windows: Record<number, string | undefined> = { [TITLE]: title, [COMMENT]: comment, [KEYWORDS]: keywords, [AUTHOR]: author, [SUBJECT]: subject };
  const plain: Record<number, string | undefined> = { [DESCRIPTION]: title, [ARTIST]: author };
  const isRight = (tag: number, entry?: ExifEntry) => {
    const value = entry && entryBytes(block, entry);
    return Boolean(value && (tag in windows && cleanText(windows[tag]) === utf16Text(value) || tag in plain && cleanText(plain[tag]) === undeclaredText(value)));
  };
  const starts = [mainStart(block), ...[[EXIF, block.exif], [GPS, block.gps]].flatMap(([tag, entries]) => entries ? [entryNumber(block, block.main.get(tag as number))!] : [])];
  const main = oldRows(block, starts[0], block.main, (tag, entry) => keep.main(tag, entry) || isRight(tag, entry)), exif = block.exif && oldRows(block, starts[1], block.exif, keep.exif);
  const used = [...starts.map(start => directorySpan(block, start)), ...main.used, ...exif?.used ?? [], ...valueSpans(block, block.gps), ...secondDirectory(block).spans];
  const bytes = withoutValues(block, [...main.gone, ...exif?.gone ?? []], used), view = viewOf(bytes);
  const compact = (start: number, rows: Row[], next: number) => {
    const size = view.getUint16(start, block.littleEndian);
    if (rows.length === size) return;
    bytes.fill(0, start, Math.min(bytes.length, start + 2 + size * 12 + 4));
    view.setUint16(start, rows.length, block.littleEndian);
    rows.forEach((entry, index) => { if ('old' in entry) bytes.set(entry.old, start + 2 + index * 12); });
    view.setUint32(start + 2 + rows.length * 12, next, block.littleEndian);
  };
  compact(starts[0], main.rows, block.next);
  if (exif) compact(starts[1], exif.rows, 0);
  return bytes;
};

const ORIENTATION = 0x0112, X_RESOLUTION = 0x011a, Y_RESOLUTION = 0x011b, COLOUR_SPACE = 0xa001, SHORT = 3, LONG = 4;
/** What describes the pixels of the old picture, beside its size: colours (also the part that names Adobe RGB), further pictures, the place of the subject. */
const OLD_COLOURS = [0x012d, 0x013e, 0x013f, 0x0211, 0x0214, 0x8773], OLD_PIXELS = { main: [...OLD_COLOURS, 0x014a], exif: [0x9214, 0xa005, 0xa214, 0xa500] };

/** Takes out the bytes of the preview in the second directory, unless they are also something else. Shortens the block when they are its end. */
const withoutPreview = (block: ExifBlock): Uint8Array => {
  const { main, exif, gps } = block, bytes = new Uint8Array(block.bytes), [from, to] = secondDirectory(block).preview;
  if (from < 8 || to > bytes.length || bytes[from] !== 0xff || bytes[from + 1] !== 0xd8) return bytes;
  const directories = [mainStart(block), entryNumber(block, main.get(EXIF)), entryNumber(block, main.get(GPS))].filter(start => start !== undefined && start + 2 <= bytes.length) as number[];
  const used = [...directories.map(start => directorySpan(block, start)), ...[main, exif, gps].flatMap(entries => valueSpans(block, entries))];
  if (used.some(([start, end]) => start < to && end > from)) return bytes;
  bytes.fill(0, from, to);
  return used.every(([, end]) => end <= from) && bytes.subarray(to).every(byte => !byte) ? bytes.subarray(0, from) : bytes;
};

/**
 * The block for the same picture turned upright: with its new size, in sRGB and without a preview. `sideways`: the sides changed places.
 * Everything else keeps its place, and the block never grows. null: it cannot be done, or nothing in it can be read.
 */
export const turnedExif = (block: ExifBlock, { width, height }: { width: number; height: number }, sideways: boolean): Uint8Array | null => {
  const { littleEndian } = block, bytes = withoutPreview(block), view = viewOf(bytes);
  /** Rows without `gone`, and with new numbers in those that are there. Returns the end of the rows. */
  const change = (start: number, gone: number[], numbers: Record<number, [type: number, value: number]>) => {
    const size = view.getUint16(start, littleEndian), rows = new Map<number, Uint8Array>();
    let at = start + 2;
    for (let left = size; left-- && at + 12 <= bytes.length; at += 12) {
      const tag = view.getUint16(at, littleEndian), entry = bytes.slice(at, at + 12), to = viewOf(entry), number = numbers[tag];
      if (gone.includes(tag) || rows.has(tag)) continue;
      if (number) {
        entry.fill(0, 2);
        to.setUint16(2, number[0], littleEndian); to.setUint32(4, 1, littleEndian);
        if (number[0] === SHORT) to.setUint16(8, number[1], littleEndian); else to.setUint32(8, number[1], littleEndian);
      }
      rows.set(tag, entry);
    }
    const [x, y] = [rows.get(X_RESOLUTION), rows.get(Y_RESOLUTION)];
    if (sideways && x && y) { const old = x.slice(2); x.set(y.subarray(2), 2); y.set(old, 2); }
    bytes.fill(0, start + 2, at);
    view.setUint16(start, rows.size, littleEndian);
    [...rows.values()].forEach((entry, index) => bytes.set(entry, start + 2 + index * 12));
    return start + 2 + rows.size * 12;
  };
  const exifStart = block.exif && entryNumber(block, block.main.get(EXIF));
  if (exifStart) change(exifStart, OLD_PIXELS.exif, { 0xa002: [LONG, width], 0xa003: [LONG, height], [COLOUR_SPACE]: [SHORT, 1] });
  const end = change(mainStart(block), OLD_PIXELS.main, { [ORIENTATION]: [SHORT, 1], 0x0100: [LONG, width], 0x0101: [LONG, height] });
  bytes.fill(0, end, end + 4); // no second directory
  // In a damaged block one directory may lie over another. The picture must not be shown turned once more.
  const after = readExif(bytes), orientation = after?.main.get(ORIENTATION);
  return after?.main.size && (!orientation || entryNumber(after, orientation) === 1) ? bytes : null;
};
