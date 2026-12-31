import type { DownloadDetails } from './downloadDetails';
import { entryBytes, entryNumber, readExif, undeclaredText, userCommentText, utf16Text, type ExifBlock, type ExifEntry } from './exif';

/**
 * Writes details into an EXIF block. A maker's own block holds offsets that nobody else can correct, so nothing old
 * moves: new directories come at the end, and the header points there.
 */

const TITLE = 0x9c9b, COMMENT = 0x9c9c, AUTHOR = 0x9c9d, KEYWORDS = 0x9c9e, SUBJECT = 0x9c9f, DESCRIPTION = 0x010e, ARTIST = 0x013b, SOFTWARE = 0x0131, MAKE = 0x010f, MODEL = 0x0110;
const EXIF = 0x8769, GPS = 0x8825, TAKEN = 0x9003, TIME_ZONE = 0x9011, SPLIT_SECOND = 0x9291, USER_COMMENT = 0x9286;

/** Without what XML forbids: control characters and halves of a surrogate pair. EXIF gets the same text as XMP. */
export const cleanText = (text = '') => text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').trim();
/** The first letters of a text and "…", never half of a surrogate pair. */
export const shortened = (text: string, letters: number) => text.length <= letters ? text : `${text.slice(0, letters).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
export const isClaudesMark = (text: string) => /metadata by claude/i.test(text);

/** An old row, which goes on pointing to its value, or a new value. That of a directory is only known when it is written. */
type Row = { tag: number; old: Uint8Array } | { tag: number; type: number; count: number; value: () => Uint8Array };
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

/** The rows that can be read and are kept. `ours`: from here on the bytes are written anew, so values there are copied. */
const oldRows = (block: ExifBlock, start: number, entries: Map<number, ExifEntry>, keep: Keep, ours = Infinity) => {
  const { bytes, littleEndian } = block, view = viewOf(bytes), size = view.getUint16(start, littleEndian), rows: Row[] = [], seen = new Set<number>();
  for (let at = start + 2, left = size; left-- && at + 12 <= bytes.length; at += 12) {
    const tag = view.getUint16(at, littleEndian), type = view.getUint16(at + 2, littleEndian), entry = entries.get(tag);
    const isEntry = entry?.type === type && entry.count === view.getUint32(at + 4, littleEndian) && [at + 8, view.getUint32(at + 8, littleEndian)].includes(entry.offset);
    // A value beyond the end would point into the new bytes. A type that is not known, as UTF-8 of EXIF 3, cannot be checked.
    if (type > 0 && type < 14 ? !isEntry : entry) continue;
    if (!keep(tag, entry) || isEntry && seen.has(tag)) continue;
    seen.add(tag);
    rows.push(entry && entry.offset >= ours && entry.offset !== at + 8 ? { tag, type, count: entry.count, value: () => entryBytes(block, entry) } : { tag, old: bytes.subarray(at, at + 12) });
  }
  return { rows, same: rows.length === size && start < ours };
};

/** What the main directory and the Exif directory keep beside these details. */
const kept = (block: ExifBlock, details: DownloadDetails): Record<'main' | 'exif', Keep> => {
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
      return tag !== SOFTWARE || !entry || !isClaudesMark(plain(entry));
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

const build = (block: ExifBlock, details: DownloadDetails, comment: string) => {
  const { littleEndian, main, exif, gps } = block, ours = oursStart(block), keep = kept(block, details);
  const parts: Uint8Array[] = []; let length = 0;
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
  const rows = [
    ...oldRows(block, mainStart(block), main, (tag, entry) => !isReplaced(tag) && keep.main(tag, entry), ours).rows,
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

  add(block.bytes.subarray(0, ours));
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
export const appendExif = (block: ExifBlock | null, details: DownloadDetails, limit: number): Uint8Array | null => {
  const old = block ?? readExif(EMPTY)!, comment = cleanText(details.comment), written = build(old, details, comment);
  if (written.length <= limit) return written;
  const letters = comment.length - Math.ceil((written.length - limit) / 2) - 1;
  const shorter = letters > 0 ? build(old, details, shortened(comment, letters)) : written;
  return shorter.length <= limit ? shorter : null;
};

/** For a block with no room for new texts: only what contradicts the details goes, and every byte else keeps its place. */
export const withoutOutdated = (block: ExifBlock, details: DownloadDetails): Uint8Array => {
  const bytes = new Uint8Array(block.bytes), view = viewOf(bytes), keep = kept(block, details);
  const { title, comment, author, subject } = details, keywords = details.keywords.join(';');
  const windows: Record<number, string | undefined> = { [TITLE]: title, [COMMENT]: comment, [KEYWORDS]: keywords, [AUTHOR]: author, [SUBJECT]: subject };
  const plain: Record<number, string | undefined> = { [DESCRIPTION]: title, [ARTIST]: author };
  const isRight = (tag: number, entry?: ExifEntry) => {
    const value = entry && entryBytes(block, entry);
    return Boolean(value && (tag in windows && cleanText(windows[tag]) === utf16Text(value) || tag in plain && cleanText(plain[tag]) === undeclaredText(value)));
  };
  const compact = (start: number, entries: Map<number, ExifEntry>, keepIn: Keep, next: number) => {
    const { rows } = oldRows(block, start, entries, keepIn), size = view.getUint16(start, block.littleEndian);
    if (rows.length === size) return;
    bytes.fill(0, start, Math.min(bytes.length, start + 2 + size * 12 + 4));
    view.setUint16(start, rows.length, block.littleEndian);
    rows.forEach((entry, index) => { if ('old' in entry) bytes.set(entry.old, start + 2 + index * 12); });
    view.setUint32(start + 2 + rows.length * 12, next, block.littleEndian);
  };
  compact(mainStart(block), block.main, (tag, entry) => keep.main(tag, entry) || isRight(tag, entry), block.next);
  if (block.exif) compact(entryNumber(block, block.main.get(EXIF))!, block.exif, keep.exif, 0);
  return bytes;
};
