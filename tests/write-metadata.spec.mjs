import { test, expect } from '@playwright/test';
import { crc32 } from 'node:zlib';
import { ascii, iptc, IPTC_UTF8, jpeg, loadSource, long, png, rational, raw, short, tiff, webp, windowsText, xmp, xmpList } from './metadata-files.mjs';

const { carryMetadata, writeMetadata } = await loadSource('utils/writeMetadata.ts');
const { appendExif, withoutOutdated } = await loadSource('utils/writeExif.ts');
const { mergeXmp } = await loadSource('utils/writeXmp.ts');
const { readFileMetadata } = await loadSource('utils/fileMetadata.ts');
const { readExif, entryBytes, entryNumber, undeclaredText } = await loadSource('utils/exif.ts');
const { readXmp } = await loadSource('utils/xmp.ts');
const { keywordParts, suggestionsFromFile, toFileDetails } = await loadSource('utils/fileDetails.ts');

const APP = 'Family Time Box foto: p1';
const none = { keywords: [APP], people: [], faces: [], enhanced: false };
const details = {
  ...none, title: 'Žatva v Ľubošovciach', comment: 'Žatva v Ľubošovciach.\nEva & Ján <pri "voze"> \u{1F33E} ťažký deň\r\nDátum: 5. marca 1989 (?)', author: 'Eva Vzorová', subject: 'Námet',
  keywords: ['Miesto: Vzorov?', 'Osoba: Ján Vzor', 'Osoba: Eva Vzorová?', 'Formát: 9x13 cm', 'pôvodný sken: img100', 'dátum odhadnutý', APP, 'leto & <zima>'],
  taken: '1989:03:05 14:30:10', date: '1989-03-05', place: 'Vzorov?', people: ['Ján Vzor', 'Eva Vzorová?'], camera: { make: 'Vymyslená', model: 'Model 1' }, gps: { latitude: 48.123456, longitude: -17.5 },
  faces: [{ name: 'Ján Vzor', x: 0.25, y: 0.5, width: 0.1, height: 0.2 }, { name: 'Eva Vzorová?', x: 0.75, y: 0.25 }], imported: { title: 'Stará', comment: 'Starý & <popis>', keywords: ['voz', 'pole'] },
};
const written = (file, given = details) => { const bytes = writeMetadata(file, given); expect(bytes).not.toBeNull(); return Buffer.from(bytes); };
const FORMATS = { jpeg, png, webp };

// What a JPEG is made of: [marker, body], and the rest from the first segment of the picture on.
const segments = file => {
  const found = [];
  let at = 2;
  while (file[at + 1] >= 0xe0) { const end = at + 2 + file.readUInt16BE(at + 2); found.push({ marker: file[at + 1], start: at, body: file.subarray(at + 4, end) }); at = end; }
  return { found, picture: file.subarray(at), at };
};
const segment = (marker, ...parts) => { const body = Buffer.concat(parts.map(part => Buffer.from(part, 'latin1'))); return Buffer.concat([Buffer.from([0xff, marker, body.length + 2 >> 8, body.length + 2 & 255]), body]); };
/** A JPEG with these segments after its start. */
const jpegWith = (...parts) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts, jpeg().subarray(2)]);
const XMP = 'http://ns.adobe.com/xap/1.0/\0';
const exifOf = file => segments(file).found.find(({ body }) => body.subarray(0, 6).toString('latin1') === 'Exif\0\0')?.body.subarray(6);
const xmpOf = file => segments(file).found.find(({ body }) => body.subarray(0, XMP.length).toString('latin1') === XMP)?.body.subarray(XMP.length).toString('utf8');
const chunksOf = file => { const found = []; for (let at = 8; at < file.length;) { const end = at + 12 + file.readUInt32BE(at); found.push(file.subarray(at, end)); at = end; } return found; };
const partsOf = file => { const found = []; for (let at = 12; at < file.length;) { const size = file.readUInt32LE(at + 4), end = at + 8 + size + size % 2; found.push([file.toString('latin1', at, at + 4), file.subarray(at + 8, at + 8 + size)]); at = end; } return found; };

for (const [name, make] of Object.entries(FORMATS)) {
  test(`${name}: everything can be read again, and a second time nothing changes`, () => {
    const file = written(make());
    const { title, comment, keywords, author, subject, camera, gps } = details;
    expect(readFileMetadata(file)).toEqual({ title, comment, keywords, author, subject, camera, gps, taken: '1989-03-05T14:30:10', pixels: { width: 60, height: 40 } });
    expect(written(file).equals(file)).toBe(true);
    // Also over the texts of another download.
    expect(written(written(make(), { ...details, title: 'Iné', comment: 'x'.repeat(2000), people: ['Iný'], keywords: ['Osoba: Iný'] })).equals(file)).toBe(true);
  });

  test(`${name}: old texts of the picture do not come back`, () => {
    const old = { exif: tiff({ main: { 0x9c9b: windowsText('Starý'), 0x9c9c: windowsText('Starý'), 0x9c9e: windowsText('Osoba: Iný'), 0x010e: ascii('Starý'), 0x0131: ascii('Skener; metadata by Claude') }, exif: { 0x9286: raw(Buffer.from('ASCII\0\0\0Starý')), 0x9003: ascii('2020:01:01 10:00:00') } }),
      xmp: xmp(xmpList('dc:title', 'Alt', 'Starý') + xmpList('dc:description', 'Alt', 'Starý') + xmpList('dc:subject', 'Bag', 'Osoba: Iný')), iptc: iptc(IPTC_UTF8, [2, 5, 'Starý'], [2, 25, 'Osoba: Iný'], [2, 80, 'Autor'], [2, 120, 'Starý']) };
    const file = written(make(old), { ...none, date: '1989', imported: { title: 'Zo súboru' } }), read = readFileMetadata(file);
    expect(read).toEqual({ keywords: [APP], pixels: { width: 60, height: 40 }, ...(name === 'jpeg' ? { author: 'Autor' } : {}) });
    expect(readExif(file.subarray(file.indexOf('II*\0'))).exif?.has(0x9003) ?? false).toBe(false);
  });
}

for (const [name, make] of Object.entries(FORMATS)) test(`${name}: Claude's mark stays only with a comment that is the picture's own`, () => {
  const mark = 'Skener; metadata by Claude', texts = { 0x9c9b: windowsText('Názov'), 0x9c9c: windowsText('Dve osoby pred domom') }, uploaded = (file, given) => toFileDetails(readFileMetadata(written(file, given)), 'a.jpg');
  for (const file of [make({ exif: tiff({ main: { ...texts, 0x0131: ascii(mark) } }) }), make({ exif: tiff({ main: texts }), xmp: xmp(`<xmp:CreatorTool>${mark}</xmp:CreatorTool>`) })]) {
    expect(uploaded(file, none)).toMatchObject({ comment: 'Dve osoby pred domom', byClaude: true });
    expect(uploaded(written(file, none), none).byClaude).toBe(true);
    for (const given of [{ ...none, comment: 'Na dvore.' }, { ...none, title: 'Na dvore.' }, { ...none, imported: { title: 'Názov' } }]) expect(uploaded(file, given).byClaude).toBeUndefined();
  }
});

for (const [name, make] of Object.entries(FORMATS)) test(`${name}: without imported texts in the details, the picture's other keywords go along`, () => {
  const old = ['rodina', 'Miesto: Staré', 'Osoba: Iný', 'dátum odhadnutý', 'Séria: Stará', 'Formát: 10x15 cm', 'pôvodný sken: img1', 'Family Time Box foto: p0', 'LETO'];
  const file = written(make({ exif: tiff({ main: { 0x9c9e: windowsText(old.join(';')) } }) }), { ...none, keywords: ['Miesto: Vzorov', APP, 'leto'] });
  expect(readFileMetadata(file).keywords).toEqual(['Miesto: Vzorov', APP, 'leto', 'rodina']);
  expect(importedIn(file)[2]).toEqual(old);
  expect(written(file, { ...none, keywords: ['Miesto: Vzorov', APP, 'leto'] }).equals(file)).toBe(true);
  expect(readFileMetadata(written(make({ exif: tiff({ main: { 0x9c9e: windowsText('rodina') } }) }), { ...none, imported: { keywords: ['voz'] } })).keywords).toEqual([APP]);
});

const importedIn = file => { const read = readXmp(file.toString('utf8').match(/<\?xpacket begin.*<\?xpacket end="w"\?>/s)[0]); return ['Title', 'Comment', 'Keywords'].map(name => read.get(`ftb:Imported${name}`)); };
for (const [name, make] of Object.entries(FORMATS)) test(`${name}: without imported texts in the details, those of the picture are kept`, () => {
  const old = { exif: tiff({ main: { 0x9c9b: windowsText('Starý názov'), 0x9c9c: windowsText('Starý & popis') } }), xmp: xmp(xmpList('dc:subject', 'Bag', 'Osoba: Iný', 'voz')) }, kept = [['Starý názov'], ['Starý & popis'], ['Osoba: Iný', 'voz']];
  const { imported, ...older } = details;
  // The app's texts win, its own are used where the app has none; so are its plain keywords, but no place and no person.
  const both = written(make(old), older), bare = written(make(old), none);
  expect(readFileMetadata(both)).toMatchObject({ title: details.title, comment: details.comment, keywords: [...details.keywords, 'voz'] });
  expect(readFileMetadata(bare)).toMatchObject({ title: 'Starý názov', comment: 'Starý & popis', keywords: [APP, 'voz'] });
  for (const file of [both, bare]) expect(importedIn(file)).toEqual(kept);
  // Again, also with other texts of the app: the first import stays, and nothing doubles.
  expect(written(both, older).equals(both)).toBe(true);
  expect(written(bare, none).equals(bare)).toBe(true);
  expect(written(both, none).toString('utf8').match(/<ftb:ImportedTitle>/g)).toHaveLength(1);
  expect(importedIn(written(both, { ...none, title: 'Iný' }))).toEqual(kept);
  // What the details bring wins over the picture and over an earlier download.
  for (const file of [make(old), both]) expect(importedIn(written(file, details))).toEqual([['Stará'], ['Starý & <popis>'], ['voz', 'pole']]);
  expect(readFileMetadata(written(make(old), { ...none, imported })).title).toBeUndefined();
  // The app's own texts are no import: a second download adds nothing.
  for (const given of [older, { ...older, comment: 'ž'.repeat(9000) }]) { const file = written(make(), given); expect(importedIn(file)).toEqual([undefined, undefined, undefined]); expect(written(file, given).equals(file)).toBe(true); }
  // A camera's text is kept, but is no title.
  const device = written(make({ exif: tiff({ main: { 0x010e: ascii('OLYMPUS DIGITAL CAMERA') } }) }), none);
  expect(readFileMetadata(device).comment).toBeUndefined();
  expect(importedIn(device)).toEqual([undefined, ['OLYMPUS DIGITAL CAMERA'], undefined]);
});

for (const little of [true, false]) test(`${little ? 'little' : 'big'} endian: camera, position, preview and maker's block keep their bytes and places`, () => {
  const maker = Buffer.from('VYMYSLENÝ výrobca\0\x10\x20\x30', 'latin1');
  const make = next => tiff({ little, main: { 0x010f: ascii('Iný výrobca'), 0x0110: ascii('Model X1'), 0x0112: short(6), 0x9c9b: windowsText('Starý') }, exif: { 0x829a: rational([1, 60]), 0x927c: raw(maker), 0x9003: ascii('2020:01:01 10:00:00'), 0x9291: ascii('123456') },
    gps: { 0: raw([2, 2, 0, 0], 1), 1: ascii('N'), 2: rational([48, 1], [30, 1], [0, 1]), 3: ascii('E'), 4: rational([17, 1], [0, 1], [0, 1]) }, next });
  const next = make(0).length, old = Buffer.concat([make(next), Buffer.alloc(6)]); // an empty second directory
  const before = readExif(old), bytes = appendExif(before, details, Infinity), after = readExif(bytes);
  // Only the values that went are empty now.
  const rest = Buffer.from(old);
  for (const entry of [before.main.get(0x9c9b), before.exif.get(0x9003), before.exif.get(0x9291)]) rest.fill(0, entry.offset, entry.offset + entryBytes(before, entry).length);
  for (const tag of [0x8769, 0x8825]) rest.fill(0, before.main.get(tag).offset, before.main.get(tag).offset + 4); // nobody reads the old directory any more
  expect(Buffer.from(bytes.subarray(8, old.length)).equals(rest.subarray(8))).toBe(true);
  expect(after.littleEndian).toBe(little);
  expect(after.next).toBe(next);
  expect(after.exif.get(0x927c)).toEqual(before.exif.get(0x927c));
  expect(after.exif.get(0x829a)).toEqual(before.exif.get(0x829a));
  expect(after.gps).toEqual(before.gps);
  expect([0x010f, 0x0110].map(tag => after.main.get(tag))).toEqual([0x010f, 0x0110].map(tag => before.main.get(tag)));
  expect(entryNumber(after, after.main.get(0x0112))).toBe(6);
  expect(undeclaredText(entryBytes(after, after.exif.get(0x9003)))).toBe('1989:03:05 14:30:10');
  expect(after.exif.has(0x9291)).toBe(false); // a part of the old second
  const start = entryNumber(after, { tag: 0, type: 4, count: 1, offset: 4 });
  for (const directory of [after.main, after.exif]) expect([...directory.keys()]).toEqual([...directory.keys()].sort((a, b) => a - b));
  for (const entry of [...after.main.values(), ...after.exif.values()]) if (entry.offset > old.length && entryBytes(after, entry).length > 4) expect(entry.offset % 2).toBe(0);
  expect(start % 2).toBe(0);
});

test('a type of EXIF 3 stays, a value beyond the end does not start to point into the new texts', () => {
  const old = tiff({ main: { 0x010f: ascii('Vymyslená'), 0xa436: raw(Buffer.from('Názov é'), 129), 0x0110: ascii('Model') } }), start = old.readUInt32LE(4);
  old.writeUInt32LE(old.length + 20, start + 2 + 12 + 8); // the model
  const bytes = Buffer.from(appendExif(readExif(old), none, Infinity)), at = bytes.readUInt32LE(4);
  expect(Array.from({ length: bytes.readUInt16LE(at) }, (_, index) => bytes.readUInt16LE(at + 2 + index * 12))).toEqual([0x010f, 0x9c9e, 0xa436]);
});

test('a time of the camera on the day that the app says stays', () => {
  const file = jpeg({ exif: tiff({ main: { 0x010f: ascii('Vymyslená') }, exif: { 0x9003: ascii('1989:03:05 16:00:00') } }) });
  expect(readFileMetadata(written(file, { ...none, taken: '1989:03:05 00:00:00', date: '1989-03-05' })).taken).toBe('1989-03-05T16:00:00');
  expect(readFileMetadata(written(file, { ...none, date: '1989-03' })).taken).toBe('1989-03-05T16:00:00');
  expect(readFileMetadata(written(file, { ...none, date: '1988' })).taken).toBeUndefined();
  expect(readFileMetadata(written(file, none)).taken).toBe('1989-03-05T16:00:00');
});

test('a JPEG keeps its other segments and the picture', () => {
  const colours = segment(0xe2, 'ICC_PROFILE\0\x01\x01', 'x'.repeat(50)), note = segment(0xfe, 'poznámka'), trailer = Buffer.from('MotionPhoto\xff\xd8\xff\xd9 video', 'latin1');
  const file = Buffer.concat([jpegWith(Buffer.from([0xff, 0xff]), segment(0xe1, 'Exif\0\0', tiff({ main: { 0x010f: ascii('A') } })), segment(0xe0, 'JFIF\0\x01\x02\x01\0\x48\0\x48\0\0'), colours, note), trailer]);
  const { found, picture } = segments(written(file));
  expect(found.map(({ marker }) => marker)).toEqual([0xe0, 0xe1, 0xe1, 0xe2, 0xfe]);
  expect(picture.equals(Buffer.concat([jpeg().subarray(2), trailer]))).toBe(true);
});

test('the IPTC part loses only its texts, also over two segments', () => {
  const records = iptc(IPTC_UTF8, [2, 5, 'Starý'], [2, 90, 'Vzorov'], [2, 25, 'Osoba: Iný']), resource = Buffer.concat([Buffer.from('8BIM\x04\x04\0\0\0\0\0', 'latin1'), Buffer.from([records.length]), records, Buffer.alloc(records.length % 2)]);
  const other = Buffer.from('8BIM\x04\x26\0\0\0\0\0\x02ab', 'latin1'), all = Buffer.concat([resource, other]);
  const file = jpegWith(segment(0xed, 'Photoshop 3.0\0', all.subarray(0, 30)), segment(0xed, 'Photoshop 3.0\0', all.subarray(30)));
  const [body] = segments(written(file)).found.filter(({ marker }) => marker === 0xed).map(({ body }) => body.subarray(14));
  const kept = iptc(IPTC_UTF8, [2, 90, 'Vzorov']);
  expect(body.equals(Buffer.concat([Buffer.from('8BIM\x04\x04\0\0\0\0\0', 'latin1'), Buffer.from([kept.length]), kept, Buffer.alloc(kept.length % 2), other]))).toBe(true);
});

test('further pictures in the file are still found', () => {
  const list = tiff({ little: false, main: { 0xb000: raw(Buffer.from('0100')), 0xb001: long(2), 0xb002: raw(Buffer.alloc(32)) } }), second = Buffer.from('\xff\xd8second', 'latin1');
  const build = () => Buffer.concat([jpegWith(segment(0xe2, 'MPF\0', list), segment(0xe1, XMP, xmp('<dc:title>Starý</dc:title>'))), second]);
  const base = 2 + 4 + 4, entry = readExif(list).main.get(0xb002).offset, length = build().length - second.length;
  list.writeUInt32BE(length, entry + 4); list.writeUInt32BE(second.length, entry + 20); list.writeUInt32BE(length - base, entry + 24);
  const file = written(build()), mpf = segments(file).found.find(({ marker }) => marker === 0xe2), header = mpf.start + 8;
  expect(file.readUInt32BE(header + entry + 4)).toBe(file.length - second.length);
  expect(file.readUInt32BE(header + entry + 8)).toBe(0);
  expect(file.subarray(header + file.readUInt32BE(header + entry + 24)).equals(second)).toBe(true);
});

const camera = filler => tiff({ main: { 0x010f: ascii('Vymyslená'), 0x9c9b: windowsText('Starý'), 0x9c9e: windowsText('Osoba: Iný') }, exif: { 0x927c: raw(Buffer.alloc(filler, 7)) } });
test('camera data of almost 64 kB stays: the comment is shortened, or only XMP is written', () => {
  const long = { ...details, comment: `${'ž'.repeat(3000)}${'\u{1F33E}'.repeat(1000)}` };
  const shorter = written(jpeg({ exif: camera(59_000) }), long), read = readFileMetadata(shorter);
  expect(exifOf(shorter).length).toBeGreaterThan(65_500);
  expect(exifOf(shorter).length).toBeLessThanOrEqual(65_527);
  expect(read.comment).toMatch(/^ž+…$/);
  expect(read).toMatchObject({ title: details.title, camera: { make: 'Vymyslená' } });
  expect(readXmp(xmpOf(shorter)).get('dc:description')).toEqual([long.comment]);
  expect(segments(shorter).picture.equals(segments(jpeg()).picture)).toBe(true);

  const full = camera(65_150), file = written(jpeg({ exif: full }), long), after = readExif(exifOf(file));
  expect(exifOf(file).length).toBe(full.length);
  expect(after.exif.get(0x927c)).toEqual(readExif(full).exif.get(0x927c));
  expect(readFileMetadata(file)).toMatchObject({ title: long.title, comment: long.comment, keywords: details.keywords, camera: { make: 'Vymyslená' } });
});

test('camera data that goes on in the next segment is not torn apart', () => {
  const block = camera(65_150), more = segment(0xe1, 'Exif\0\0', 'pokračovanie');
  const { found } = segments(written(jpegWith(segment(0xe1, 'Exif\0\0', block), more)));
  expect(found.slice(0, 2).map(({ body }) => body.length)).toEqual([block.length + 6, 18]);
  expect(xmpOf(written(jpegWith(segment(0xe1, 'Exif\0\0', block), more)))).toContain('Vzorov?');
});

const says = (file, text) => [Buffer.from(text), Buffer.from(text, 'utf16le')].some(bytes => Buffer.from(file).includes(bytes));
const REMOVED = { 0x9c9e: windowsText('Osoba: Peter Odstránený'), 0x010e: ascii('Peter Odstránený'), 0x9c9b: windowsText('Ó') }, removedNote = { 0x9286: raw(Buffer.from('ASCII\0\0\0Peter Odstránený')) };
for (const [name, make] of Object.entries(FORMATS)) test(`${name}: a removed name is not in the bytes any more`, () => {
  const old = tiff({ main: { 0x010f: ascii('Vymyslená'), ...REMOVED }, exif: { 0x829a: rational([1, 60]), ...removedNote } }), given = { ...none, imported: { title: 'Názov' } };
  const file = written(make({ exif: old }), given);
  expect(says(file, 'Peter')).toBe(false);
  expect(says(file, 'Vymyslená')).toBe(true);
  expect(written(file, given).equals(file)).toBe(true);
});

test('a removed name is not in the bytes of a second block, or of one without room for new texts', () => {
  const block = (maker, more = {}) => tiff({ main: { 0x010f: ascii('Vymyslená'), ...REMOVED, ...more }, exif: { 0x829a: rational([1, 60]), 0x927c: raw(Buffer.alloc(maker, 7)), ...removedNote } });
  const given = { ...none, comment: 'Nový', imported: { title: 'Názov' } };
  // In a block over two segments the main directory has to stand at the start.
  const mainFirst = old => {
    const start = old.readUInt32LE(4), size = 2 + old.readUInt16LE(start) * 12 + 4, sizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1 }, moved = Buffer.concat([old.subarray(0, 8), old.subarray(start, start + size), old.subarray(8)]);
    const move = at => { for (let left = moved.readUInt16LE(at), row = at + 2; left--; row += 12) if (sizes[moved.readUInt16LE(row + 2)] * moved.readUInt32LE(row + 4) > 4 || moved.readUInt16LE(row) === 0x8769) moved.writeUInt32LE(moved.readUInt32LE(row + 8) + size, row + 8); };
    moved.fill(0, start + size, start + 2 * size); moved.writeUInt32LE(8, 4);
    move(8); const read = readExif(moved); move(entryNumber(read, read.main.get(0x8769)));
    return moved;
  };
  for (const [old, parts] of [[block(65_280), 1], [mainFirst(block(90_000)), 2]]) {
    const file = written(jpegWith(...parts === 1 ? [segment(0xe1, 'Exif\0\0', old)] : exifSegments(old)), given), after = wholeExif(file), before = readExif(old);
    expect(says(file, 'Peter')).toBe(false);
    expect(after.length).toBe(old.length); // no room, so nothing moves
    expect(Buffer.from(entryBytes(readExif(after), readExif(after).exif.get(0x927c))).equals(Buffer.alloc(before.exif.get(0x927c).count, 7))).toBe(true);
  }
  const second = written(jpegWith(segment(0xe1, 'Exif\0\0', tiff({ main: { 0x010f: ascii('Prvý') } })), segment(0xe1, 'Exif\0\0', block(10))), given);
  expect(says(second, 'Peter')).toBe(false);
  expect(says(second, 'Vymyslená')).toBe(true);
});

test('bytes of a value that goes stay where another row, or the second directory, uses them', () => {
  const text = '1999:01:01 10:00:00', old = tiff({ main: { 0x010f: ascii('Peter Odstránený'), 0x010e: ascii('Peter Odstránený') }, exif: { 0x9003: ascii(text), 0x9004: ascii(text) } }), rows = readExif(old);
  // Programs may write the same text once: the kept row points to the value of the one that goes.
  const point = (start, tag, to) => { for (let at = start + 2; ; at += 12) if (old.readUInt16LE(at) === tag) return old.writeUInt32LE(to, at + 8); }, main = old.readUInt32LE(4), exif = entryNumber(rows, rows.main.get(0x8769));
  point(main, 0x010f, rows.main.get(0x010e).offset); point(exif, 0x9004, rows.exif.get(0x9003).offset);
  for (const limit of [Infinity, 0]) {
    const after = readExif(limit ? appendExif(readExif(old), details, limit) : withoutOutdated(readExif(old), details));
    expect(undeclaredText(entryBytes(after, after.main.get(0x010f)))).toBe('Peter Odstránený');
    expect(undeclaredText(entryBytes(after, after.exif.get(0x9004)))).toBe(text);
  }
  const preview = tiff({ main: { 0x010e: ascii('Spoločný text') } }), start = preview.readUInt32LE(4), at = preview.length, whole = Buffer.concat([preview, preview.subarray(start, start + 18)]);
  whole.writeUInt32LE(at, start + 14); // the second directory has the same row
  for (const bytes of [appendExif(readExif(whole), details, Infinity), withoutOutdated(readExif(whole), details)]) expect(says(bytes, 'Spoločný text')).toBe(true);
});

/** An EXIF block as segments of at most 65,000 bytes. */
const exifSegments = block => Array.from({ length: Math.ceil(block.length / 65_000) }, (_, index) => segment(0xe1, 'Exif\0\0', block.subarray(index * 65_000, (index + 1) * 65_000)));
const wholeExif = file => Buffer.concat(segments(file).found.filter(({ body }) => body.toString('latin1', 0, 6) === 'Exif\0\0').map(({ body }) => body.subarray(6)));
test("a maker's block and a preview that lie in or across the next segment stay", () => {
  const maker = Buffer.alloc(90_000, 'výrobca '), old = tiff({ main: { 0x010f: ascii('Vymyslená'), 0x9c9b: windowsText('Starý'), 0x9c9e: windowsText('Osoba: Iný') }, exif: { 0x927c: raw(maker), 0x9286: raw(Buffer.from('ASCII\0\0\0Starý')) }, next: 66_000 });
  // As cameras do it, with the directories at the start; the values are those of `old`, moved by `base`.
  const front = Buffer.concat([old.subarray(0, 8), Buffer.alloc(2 + 3 * 12 + 4)]);
  const block = Buffer.concat([front, Buffer.alloc(200), old]), base = 250;
  const view = (at, value) => block.writeUInt32LE(value, at);
  block.writeUInt16LE(3, 8);
  Buffer.from([0x0f, 1, 2, 0, 11, 0, 0, 0]).copy(block, 10); view(18, base + old.indexOf(Buffer.from('Vymyslená\0')));
  Buffer.from([0x9b, 0x9c, 1, 0, 12, 0, 0, 0]).copy(block, 22); view(30, base + old.indexOf(Buffer.from('Starý\0', 'utf16le')));
  Buffer.from([0x69, 0x87, 4, 0, 1, 0, 0, 0]).copy(block, 34); view(42, 60);
  view(46, 66_000);
  block.writeUInt16LE(1, 60); Buffer.from([0x7c, 0x92, 7, 0]).copy(block, 62); view(66, maker.length); view(70, base + old.indexOf(maker));
  view(4, 8);
  for (const given of [none, details]) {
    const file = written(jpegWith(...exifSegments(block)), given), whole = wholeExif(file), after = readExif(whole);
    expect(whole.length).toBe(block.length);
    expect(after.next).toBe(66_000);
    expect(after.main.has(0x9c9b)).toBe(false);
    expect(after.main.has(0x010f)).toBe(true);
    expect(after.exif.get(0x927c)).toEqual(readExif(block).exif.get(0x927c));
    expect(Buffer.from(entryBytes(after, after.exif.get(0x927c))).equals(maker)).toBe(true);
    expect(segments(file).found.slice(0, 2).map(({ body }) => body.length)).toEqual([65_006, block.length - 65_000 + 6]);
    expect(written(file, given).equals(file)).toBe(true);
  }
});

test('an orientation that browsers do not read, as its directory lies in a further segment, does not begin to count', async ({ page }) => {
  const main = { 0x010f: ascii('Vymyslená'), 0x0112: short(6) }, size = 2 + 3 * 12 + 4;
  const block = filler => tiff({ main, exif: { 0x927c: raw(Buffer.alloc(filler, 7)) } }), start = block(40_000).readUInt32LE(4);
  const split = (bytes, at) => [segment(0xe1, 'Exif\0\0', bytes.subarray(0, at)), ...exifSegments(bytes.subarray(at))];
  const cases = { late: split(block(40_000), 20_000), 'late, too long for one': split(block(90_000), 65_000), 'cut before the orientation': split(block(40_000), start + 2 + 12), 'cut after the orientation': split(block(40_000), start + 2 + 24), 'whole in the first': split(block(40_000), start + size) };
  await page.goto('/');
  const shown = await page.evaluate(async ({ cases, details }) => {
    const { writeMetadata } = await import('/utils/writeMetadata.ts'), canvas = Object.assign(document.createElement('canvas'), { width: 90, height: 61 });
    const plain = new Uint8Array(await (await new Promise(done => canvas.toBlob(done, 'image/jpeg'))).arrayBuffer());
    const size = async bytes => { const picture = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })); return [picture.width, picture.height]; };
    const shown = {};
    for (const [name, parts] of Object.entries(cases)) {
      const file = new Uint8Array([...plain.subarray(0, 2), ...parts, ...plain.subarray(2)]), after = writeMetadata(file, details);
      shown[name] = [await size(file), await size(after), new TextDecoder().decode(after).match(/stArea:x="(.*?)" stArea:y="(.*?)"/).slice(1).map(Number)];
    }
    return shown;
  }, { cases: Object.fromEntries(Object.entries(cases).map(([name, parts]) => [name, [...Buffer.concat(parts)]])), details });
  for (const [name, [before, after, face]] of Object.entries(shown)) { expect(after, name).toEqual(before); expect(face, name).toEqual(before[0] === 61 ? [0.5, 0.75] : [0.25, 0.5]); }
  expect(shown.late[0]).toEqual([90, 61]);
  expect(shown['whole in the first'][0]).toEqual([61, 90]);
});

test('segments after the first table of the picture, and second ones, keep no old texts and lose nothing else', () => {
  const table = segment(0xdb, '\0', Buffer.alloc(64, 1)), comment = segment(0xfe, 'poznamka'), records = iptc(IPTC_UTF8, [2, 25, 'Osoba: Iný'], [2, 90, 'Vzorov']);
  const exif = (make, title) => segment(0xe1, 'Exif\0\0', tiff({ main: { 0x010f: ascii(make), 0x9c9b: windowsText(title), 0x9c9e: windowsText('Osoba: Iný') } }));
  const packet = (name, value) => segment(0xe1, XMP, xmp(`${xmpList('dc:subject', 'Bag', 'Osoba: Iný')}<dc:${name}>${value}</dc:${name}>`, 'xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:DateCreated="2020-01-01"'));
  const photoshop = segment(0xed, 'Photoshop 3.0\0', '8BIM\x04\x04\0\0\0\0\0', Buffer.from([records.length]), records, Buffer.alloc(records.length % 2));
  const old = [exif('Prvý', 'Starý'), exif('Druhý', 'Starý'), packet('rights', 'Práva'), packet('source', 'Zdroj')], rest = jpeg().subarray(2);
  for (const file of [jpegWith(...old, photoshop, table, comment), jpegWith(table, ...old, photoshop, comment)]) {
    const after = written(file), all = after.toString('latin1');
    for (const gone of [Buffer.from('Osoba: Iný'), Buffer.from('2020-01-01')]) expect(after.includes(gone)).toBe(false);
    for (const kept of ['Prvý', 'Druhý', 'Práva', 'Zdroj', 'poznamka', 'Vzorov']) expect(after.includes(Buffer.from(kept)), kept).toBe(true);
    const exifs = [...all.matchAll(/\xff\xe1(..)Exif\0\0/gs)].map(({ index }) => readExif(after.subarray(index + 10, index + 2 + after.readUInt16BE(index + 2))));
    expect(exifs.map(({ main }) => [main.has(0x9c9b), main.has(0x9c9e)])).toEqual([[true, true], [false, false]]);
    expect(after.includes(table)).toBe(true);
    expect(after.subarray(-rest.length).equals(rest)).toBe(true);
    expect(written(after).equals(after)).toBe(true);
  }
});

test('with no room for XMP an old date goes and an author stays; with no room at all the answer is null', () => {
  const foreign = xmp(`<x:other xmlns:x="urn:x">${'y'.repeat(64_500)}</x:other>${xmpList('dc:creator', 'Seq', 'Eva Vzorová')}`, 'xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:DateCreated="2020-01-01"');
  const packet = readXmp(xmpOf(written(jpeg({ xmp: foreign }), details)));
  expect(packet.get('photoshop:DateCreated')).toBeUndefined();
  expect(packet.get('dc:creator')).toEqual(['Eva Vzorová']);
  expect(packet.get('x:other')[0]).toHaveLength(64_500);
  expect(writeMetadata(jpeg({ exif: camera(65_150), xmp: foreign }), details)).toBeNull();
});

test('XMP that is too long: the comment is shortened, then the imported texts; other properties stay', () => {
  const size = file => segments(file).found.find(({ body }) => body.toString('latin1', 0, XMP.length) === XMP).body.length;
  const property = filler => xmp(`<x:other xmlns:x="urn:x">${'y'.repeat(filler)}</x:other>${xmpList('dc:subject', 'Bag', 'Osoba: Iný')}`);
  const big = { ...details, comment: 'č'.repeat(8000), imported: { title: 'Názov', comment: 'š'.repeat(8000), keywords: Array.from({ length: 500 }, (_, index) => `kľúčové slovo ${index}`) } };
  const one = written(jpeg({ xmp: property(15_000) }), big), text = readXmp(xmpOf(one));
  expect(size(one)).toBeGreaterThan(65_500); expect(size(one)).toBeLessThanOrEqual(65_533);
  expect(text.get('dc:description')[0]).toMatch(/^č{501,7999}…$/);
  expect(text.get('ftb:ImportedComment')).toEqual([big.imported.comment]);
  expect(text.get('x:other')[0]).toHaveLength(15_000);
  const two = readXmp(xmpOf(written(jpeg({ xmp: property(45_000) }), big)));
  expect(two.get('dc:description')[0]).toHaveLength(501);
  expect(two.get('ftb:ImportedKeywords').at(-1)).toBe('…');
  expect(two.get('dc:subject')).toEqual(details.keywords);
  const three = readXmp(xmpOf(written(jpeg({ xmp: property(65_000) }), big)));
  expect(three.get('x:other')[0]).toHaveLength(65_000);
  expect(three.has('dc:subject')).toBe(false); // no room, but the removed person is gone
});

test('XMP: other prefixes, attributes, a mark at the start, several descriptions', () => {
  const packet = `\uFEFF<?xpacket begin="" id="x"?><!-- c --><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:d="http://purl.org/dc/elements/1.1/">
    <r:Description r:about='uuid:1' xmlns:p="http://ns.adobe.com/photoshop/1.0/" p:City="Vzorov" p:DateCreated="2020-01-01" p:Credit='A &amp; "B"'><d:subject><r:Bag><r:li>Osoba: Iný</r:li></r:Bag></d:subject><d:rights>Práva</d:rights></r:Description>
    <r:Description r:about='uuid:1' xmlns:m="http://ns.microsoft.com/photo/1.2/"><m:RegionInfo r:parseType="Resource"><m:Regions/></m:RegionInfo></r:Description></r:RDF>${' '.repeat(2000)}<?xpacket end="w"?>`;
  const merged = mergeXmp(packet, details), read = readXmp(merged);
  expect(merged).not.toMatch(/Iný|RegionInfo|2020/);
  expect(merged.match(/Description /g)).toHaveLength(2);
  expect(merged.match(/about='uuid:1'/g)).toHaveLength(2);
  expect(Object.fromEntries(['photoshop:City', 'photoshop:Credit', 'dc:rights', 'photoshop:DateCreated', 'dc:subject'].map(name => [name, read.get(name)]))).toEqual({
    'photoshop:City': ['Vzorov'], 'photoshop:Credit': ['A & "B"'], 'dc:rights': ['Práva'], 'photoshop:DateCreated': ['1989-03-05T14:30:10'], 'dc:subject': details.keywords });
  expect(mergeXmp(merged, details)).toBe(merged);
  expect(merged).not.toContain('      ');
});

const RDF = 'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"';
for (const [what, packet] of Object.entries({
  'cut off': xmp('<dc:rights>A</dc:rights>').toString().slice(0, -60), 'a tag not closed': xmp('<dc:rights>A').toString(), 'a lonely &': xmp('<dc:rights>A & B</dc:rights>').toString(), 'an unknown prefix': xmp('<neznama:a>A</neznama:a>').toString(),
  'a control character': xmp('<dc:rights>A\x01</dc:rights>').toString(), 'a forbidden number': xmp('<dc:rights>&#1;</dc:rights>').toString(), 'an attribute twice': xmp('', 'dc:a="1" dc:a="2"').toString(), 'no RDF': '<a/>', 'empty RDF': `<rdf:RDF ${RDF}/>`, 'no XML': 'nonsense', empty: '',
})) test(`a damaged packet is replaced by a fresh one: ${what}`, () => { expect(mergeXmp(packet, details)).toBe(mergeXmp(null, details)); });

test('letters that XML forbids are left out', () => {
  const merged = mergeXmp(null, { ...none, title: 'A\0B\x0b\uD800C\uFFFE\u{1F33E}' });
  expect(readXmp(merged).get('dc:title')).toEqual(['ABC\u{1F33E}']);
  expect(readFileMetadata(written(jpeg(), { ...none, title: 'A\0B\x0b\uD800C' })).title).toBe('ABC');
});

test('an XMP that goes on in further segments is still named', () => {
  const guid = '0123456789ABCDEF0123456789ABCDEF', more = segment(0xe1, 'http://ns.adobe.com/xmp/extension/\0', guid, '\0\0\0\x05\0\0\0\0', '<a/>\n');
  for (const packet of [xmp('', `xmlns:xmpNote="http://ns.adobe.com/xmp/note/" xmpNote:HasExtendedXMP="${guid}"`), 'damaged']) {
    const file = written(jpegWith(segment(0xe1, XMP, packet), more));
    expect(xmpOf(file)).toContain(`xmpNote:HasExtendedXMP="${guid}"`);
    expect(file.includes(more)).toBe(true);
    expect(readFileMetadata(file).title).toBe(details.title);
  }
});

test('XMP says people, place, date, the imported texts and the use of AI', () => {
  const properties = given => Object.fromEntries(['Iptc4xmpExt:PersonInImage', 'Iptc4xmpCore:Location', 'photoshop:DateCreated', 'ftb:ImportedTitle', 'ftb:ImportedComment', 'ftb:ImportedKeywords', 'Iptc4xmpExt:DigitalSourceType'].flatMap(name => { const value = readXmp(mergeXmp(null, given)).get(name); return value ? [[name.split(':')[1], value]] : []; }));
  expect(properties({ ...details, enhanced: true })).toEqual({ PersonInImage: details.people, Location: ['Vzorov?'], DateCreated: ['1989-03-05T14:30:10'], ImportedTitle: ['Stará'], ImportedComment: ['Starý & <popis>'], ImportedKeywords: ['voz', 'pole'],
    DigitalSourceType: ['http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia'] });
  for (const date of ['1989', '1989-03']) expect(properties({ ...none, date })).toEqual({ DateCreated: [date] });
  expect(properties({ ...none, date: '1989-03-05', taken: '1989:03:05 00:00:00' })).toEqual({ DateCreated: ['1989-03-05'] });
});

const areas = file => [...file.toString('utf8').matchAll(/stArea:x="(.*?)" stArea:y="(.*?)" stArea:w="(.*?)" stArea:h="(.*?)" stArea:unit="normalized"\/><mwg-rs:Name>(.*?)</g)].map(([, x, y, w, h, name]) => [name, ...[x, y, w, h].map(Number)]);
test('faces are given for the stored picture; without a size they get 8 % of the shorter side', () => {
  const file = written(jpeg({ width: 100, height: 50 }));
  expect(areas(file)).toEqual([['Ján Vzor', 0.25, 0.5, 0.1, 0.2], ['Eva Vzorová?', 0.75, 0.25, 0.04, 0.08]]);
  expect(file.toString('utf8')).toContain('stDim:w="100" stDim:h="50" stDim:unit="pixel"');
  for (const [orientation, x, y, w, h] of [[2, 0.7, 0.4, 0.1, 0.2], [3, 0.7, 0.6, 0.1, 0.2], [4, 0.3, 0.6, 0.1, 0.2], [5, 0.4, 0.3, 0.2, 0.1], [6, 0.4, 0.7, 0.2, 0.1], [7, 0.6, 0.7, 0.2, 0.1], [8, 0.6, 0.3, 0.2, 0.1]])
    expect(areas(written(jpeg({ exif: tiff({ main: { 0x0112: short(orientation) } }) }), { ...none, faces: [{ name: 'Eva', x: 0.3, y: 0.4, width: 0.1, height: 0.2 }] }))).toEqual([['Eva', x, y, w, h]]);
  expect(areas(written(jpeg(), { ...none, faces: [{ name: 'Eva', x: 0, y: 0.5, width: 0.2, height: 0.2 }] }))).toEqual([['Eva', 0.05, 0.5, 0.1, 0.2]]);
});

test('PNG: right checksums, the picture stays, its own old texts go', () => {
  const text = Buffer.from('tEXtTitle\0Stary', 'latin1'), chunk = Buffer.alloc(text.length + 8), plain = png({ perMetre: 5000 });
  chunk.writeUInt32BE(text.length - 4); text.copy(chunk, 4); chunk.writeUInt32BE(crc32(text), text.length + 4);
  const file = written(Buffer.concat([plain.subarray(0, 33), chunk, plain.subarray(33)])), chunks = chunksOf(file);
  expect(chunks.map(bytes => bytes.toString('latin1', 4, 8))).toEqual(['IHDR', 'eXIf', 'iTXt', 'pHYs', 'IDAT', 'IEND']);
  for (const bytes of chunks) expect(bytes.readUInt32BE(bytes.length - 4)).toBe(crc32(bytes.subarray(4, -4)));
  expect(Buffer.concat(chunks.slice(3)).equals(plain.subarray(33))).toBe(true);
});

test('PNG: an EXIF part after the picture stays there, as browsers do not turn the picture by it', async ({ page }) => {
  const exif = tiff({ main: { 0x0112: short(6), 0x010f: ascii('Vymyslená') } }), file = written(png({ exif }));
  expect(chunksOf(file).map(bytes => bytes.toString('latin1', 4, 8))).toEqual(['IHDR', 'iTXt', 'IDAT', 'eXIf', 'IEND']);
  expect(areas(file)[0]).toEqual(['Ján Vzor', 0.25, 0.5, 0.1, 0.2]);
  await page.goto('/');
  const sizes = await page.evaluate(async ({ exif, details }) => {
    const { writeMetadata } = await import('/utils/writeMetadata.ts'), canvas = document.createElement('canvas'); canvas.width = 90; canvas.height = 61;
    const plain = new Uint8Array(await (await new Promise(done => canvas.toBlob(done, 'image/png'))).arrayBuffer()), chunk = new Uint8Array(exif);
    const size = async bytes => { const picture = new Image(); picture.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' })); await picture.decode(); return [picture.naturalWidth, picture.naturalHeight]; };
    const sizes = [];
    for (const at of [33, plain.length - 12]) { const file = new Uint8Array([...plain.subarray(0, at), ...chunk, ...plain.subarray(at)]); sizes.push(await size(file), await size(writeMetadata(file, details))); }
    return sizes;
  }, { exif: [...chunksOf(png({ exif })).find(bytes => bytes.toString('latin1', 4, 8) === 'eXIf')], details });
  expect(sizes).toEqual([[61, 90], [61, 90], [90, 61], [90, 61]]);
});

test('WebP: a simple file becomes an extended one with size and transparency; an animation stays one', () => {
  const file = (...parts) => { const body = Buffer.concat([Buffer.from('WEBP'), ...parts.flatMap(([type, bytes]) => { const size = Buffer.alloc(4); size.writeUInt32LE(bytes.length); return [Buffer.from(type), size, bytes, Buffer.alloc(bytes.length % 2)]; })]), size = Buffer.alloc(4); size.writeUInt32LE(body.length); return Buffer.concat([Buffer.from('RIFF'), size, body]); };
  const lossless = alpha => { const bytes = Buffer.alloc(21); bytes[0] = 0x2f; bytes.writeUInt32LE((299 | 199 << 14 | alpha << 28) >>> 0, 1); return bytes; };
  const lossy = Buffer.concat([Buffer.from([0, 0, 0, 0x9d, 1, 0x2a, 44, 1, 200, 0]), Buffer.alloc(9)]), animated = Buffer.concat([Buffer.from([0x02, 0, 0, 0, 43, 1, 0, 199, 0, 0])]);
  for (const [parts, flags] of [[[['VP8L', lossless(1)]], 0x1c], [[['VP8L', lossless(0)]], 0x0c], [[['VP8 ', lossy]], 0x0c], [[['VP8X', animated], ['ANIM', Buffer.alloc(6)], ['ANMF', Buffer.alloc(33)]], 0x0e]]) {
    const result = written(file(...parts)), found = partsOf(result);
    expect(result.readUInt32LE(4)).toBe(result.length - 8);
    expect(found.map(([type]) => type)).toEqual(['VP8X', ...parts.map(([type]) => type).filter(type => type !== 'VP8X'), 'EXIF', 'XMP ']);
    expect([...found[0][1]]).toEqual([flags, 0, 0, 0, 43, 1, 0, 199, 0, 0]);
    for (const [type, bytes] of parts) if (type !== 'VP8X') expect(found.find(([name]) => name === type)[1].equals(bytes)).toBe(true);
  }
});

test('other formats and files that are cut off give null, wherever the cut is', () => {
  for (const file of [Buffer.from('GIF89a\x01\0\x01\0'), tiff({ main: { 0x0100: long(5) } }), Buffer.alloc(0), Buffer.from('RIFF')]) expect(writeMetadata(file, details)).toBeNull();
  for (const make of Object.values(FORMATS)) {
    const file = make({ exif: tiff({ main: { 0x010f: ascii('A') } }), xmp: xmp('<dc:title>A</dc:title>') });
    for (let length = 0; length < file.length; length++) expect(writeMetadata(file.subarray(0, length), details), `${length}`).toBeNull();
  }
});

test('damaged details of the picture do not stop it', () => {
  for (const make of Object.values(FORMATS)) {
    const exif = tiff({ main: { 0x010f: ascii('Vymyslená'), 0x9c9b: windowsText('Starý') }, exif: { 0x9003: ascii('2020:01:01 10:00:00') }, gps: { 1: ascii('N') } });
    for (let at = 0; at < exif.length; at++) {
      const damaged = Buffer.from(exif); damaged[at] = 0xff;
      expect(readFileMetadata(written(make({ exif: damaged }))), `${at}`).toMatchObject({ title: details.title, comment: details.comment, keywords: details.keywords });
    }
  }
});

for (const [name, make] of Object.entries(FORMATS)) test(`${name}: uploaded again, it says the same`, () => {
  const file = toFileDetails(readFileMetadata(written(make())), 'a.jpg'), parts = keywordParts(file.keywords);
  expect(file).toMatchObject({ printSize: '9 × 13 cm', originalScan: 'img100', comment: details.comment, camera: details.camera, gps: details.gps });
  expect(parts).toMatchObject({ place: 'Vzorov?', people: ['Ján Vzor', 'Eva Vzorová?'], estimated: true, photoId: 'p1', other: ['leto & <zima>'] });
  expect(suggestionsFromFile(file)).toMatchObject({ dateOfPhoto: '1989-03-05', location: 'Vzorov', unconfirmed: { date: true, location: true } });
});

test('the browser shows all three with the same pixels, and its XML parser reads the packets', async ({ page }) => {
  await page.goto('/');
  const results = await page.evaluate(async ({ details, packets }) => {
    const { writeMetadata } = await import('/utils/writeMetadata.ts');
    const canvas = document.createElement('canvas'); canvas.width = 37; canvas.height = 21;
    const context = canvas.getContext('2d'); context.fillStyle = 'rgba(200, 30, 60, 0.5)'; context.fillRect(3, 4, 20, 9);
    const pixels = async bytes => { const picture = await createImageBitmap(new Blob([bytes])), shown = new OffscreenCanvas(picture.width, picture.height).getContext('2d'); shown.drawImage(picture, 0, 0); return [picture.width, ...shown.getImageData(0, 0, picture.width, picture.height).data].join(); };
    const same = [];
    for (const [type, quality] of [['image/jpeg', 0.9], ['image/png'], ['image/webp', 0.8], ['image/webp', 1]]) {
      const before = new Uint8Array(await (await new Promise(done => canvas.toBlob(done, type, quality))).arrayBuffer()), after = writeMetadata(before, details);
      same.push(after.length > before.length && await pixels(before) === await pixels(after));
    }
    return { same, errors: packets.map(packet => new DOMParser().parseFromString(packet, 'text/xml').querySelector('parsererror')?.textContent ?? '') };
  }, { details, packets: [mergeXmp(null, details, { width: 6, height: 4, orientation: 1 }), mergeXmp(xmp('<dc:rights>A</dc:rights>', 'xmp:Rating="5"').toString(), details), xmpOf(written(jpeg()))] });
  expect(results).toEqual({ same: [true, true, true, true], errors: ['', '', ''] });
});

// ---- A turned picture: `carryMetadata`

const SIDEWAYS = { width: 40, height: 60 }, TIFF_NAMES = 'xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:exif="http://ns.adobe.com/exif/1.0/"';
const carried = (from, to = jpeg(SIDEWAYS), size = SIDEWAYS) => Buffer.from(carryMetadata(from, to, size));
const numbersOf = (block, directory, ...tags) => tags.map(tag => entryNumber(block, block[directory].get(tag)));

for (const little of [true, false]) test(`turned, ${little ? 'little' : 'big'} endian: new size and orientation, no preview, the maker's block in its place`, () => {
  const maker = Buffer.from('VYMYSLENÝ výrobca', 'latin1'), preview = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from('nahlad'), Buffer.alloc(300, 9), Buffer.from([0xff, 0xd9])]);
  const main = { 0x0100: short(60), 0x0101: short(40), 0x010f: ascii('Vymyslená'), 0x0112: short(6), 0x011a: rational([300, 1]), 0x011b: rational([200, 1]), 0x013e: rational([1, 3], [1, 3]) };
  const exif = { 0x927c: raw(maker), 0x9214: short(5, 6), 0xa001: short(0xffff), 0xa002: long(60), 0xa003: short(40), 0xa005: long(8) };
  const plain = tiff({ little, main, exif }), at = plain.length, second = Buffer.alloc(2 + 24 + 4), u16 = little ? 'writeUInt16LE' : 'writeUInt16BE', u32 = little ? 'writeUInt32LE' : 'writeUInt32BE';
  second[u16](2, 0);
  [[0x0201, at + second.length], [0x0202, preview.length]].forEach(([tag, value], index) => { second[u16](tag, 2 + index * 12); second[u16](4, 4 + index * 12); second[u32](1, 6 + index * 12); second[u32](value, 10 + index * 12); });
  const old = Buffer.concat([tiff({ little, main, exif, next: at }), second, preview]), before = readExif(old), untouched = Buffer.from(old);
  const file = carried(jpeg({ exif: old })), after = readExif(exifOf(file));
  expect(old.equals(untouched)).toBe(true);
  expect(numbersOf(after, 'main', 0x0100, 0x0101, 0x0112, 0x011a, 0x011b)).toEqual([40, 60, 1, 200, 300]);
  expect(numbersOf(after, 'exif', 0xa001, 0xa002, 0xa003)).toEqual([1, 40, 60]);
  expect([after.next, after.main.has(0x013e), after.exif.has(0x9214), after.exif.has(0xa005)]).toEqual([0, false, false, false]);
  expect(after.exif.get(0x927c)).toEqual(before.exif.get(0x927c));
  expect(Buffer.from(entryBytes(after, after.exif.get(0x927c))).equals(maker)).toBe(true);
  expect(file.includes('nahlad')).toBe(false);
  expect(exifOf(file).length).toBe(old.length - preview.length);
  // Half a turn: x and y stay.
  expect(numbersOf(readExif(exifOf(carried(jpeg({ exif: old }), jpeg(), { width: 60, height: 40 }))), 'main', 0x0100, 0x0101, 0x011a, 0x011b)).toEqual([60, 40, 300, 200]);
});

test('turned: XMP keeps its texts, with the new size and without old areas, previews and further pictures', () => {
  const packet = xmp(`${xmpList('dc:title', 'Alt', 'Žatva')}<tiff:ImageWidth>60</tiff:ImageWidth><tiff:YResolution>200/1</tiff:YResolution><mwg-rs:Regions xmlns:mwg-rs="http://www.metadataworkinggroup.com/schemas/regions/" rdf:parseType="Resource"><mwg-rs:AppliedToDimensions/></mwg-rs:Regions><xmp:Thumbnails><rdf:Alt/></xmp:Thumbnails>`,
    `${TIFF_NAMES} tiff:Orientation="6" tiff:XResolution="300/1" exif:PixelXDimension="60" exif:PixelYDimension="40" exif:ColorSpace="65535" exif:FNumber="28/10" xmlns:xmpNote="http://ns.adobe.com/xmp/note/" xmpNote:HasExtendedXMP="0123" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MotionPhoto="1" GCamera:BurstID="b"`);
  for (const [make, to, find] of [[jpeg, jpeg(SIDEWAYS), xmpOf], [png, png(SIDEWAYS), file => file.toString('utf8')], [webp, jpeg(SIDEWAYS), xmpOf]]) {
    const text = find(carried(make({ xmp: packet }), to)), read = readXmp(text);
    expect(Object.fromEntries(['dc:title', 'tiff:Orientation', 'tiff:ImageWidth', 'tiff:XResolution', 'tiff:YResolution', 'exif:PixelXDimension', 'exif:PixelYDimension', 'exif:ColorSpace', 'exif:FNumber', 'GCamera:BurstID'].map(name => [name, read.get(name)?.join()])))
      .toEqual({ 'dc:title': 'Žatva', 'tiff:Orientation': '1', 'tiff:ImageWidth': '40', 'tiff:XResolution': '200/1', 'tiff:YResolution': '300/1', 'exif:PixelXDimension': '40', 'exif:PixelYDimension': '60', 'exif:ColorSpace': '1', 'exif:FNumber': '28/10', 'GCamera:BurstID': 'b' });
    expect(text).not.toMatch(/Regions|Thumbnails|MotionPhoto|HasExtended|tiff:ImageLength/);
  }
  // Turned back, it says the same as before, and nothing has gathered.
  const once = carried(jpeg({ xmp: packet })), back = carried(once, jpeg(), { width: 60, height: 40 });
  expect(readXmp(xmpOf(back)).get('tiff:XResolution')).toEqual(['300/1']);
  expect(xmpOf(back).length).toBe(xmpOf(once).length);
});

test('turned: XMP that almost fills its segment is never lost', () => {
  const all = 'tiff:Orientation="6" tiff:XResolution="300/1" tiff:YResolution="200/1" tiff:ImageWidth="60" tiff:ImageLength="40" exif:PixelXDimension="60" exif:PixelYDimension="40" exif:ColorSpace="65535"';
  const texts = `${xmpList('dc:title', 'Alt', 'Žatva')}${xmpList('dc:subject', 'Bag', 'leto', 'voz')}`, bare = packet => Buffer.from(packet.toString().replace(/<\?xpacket.*?\?>\s*/g, ''));
  const most = 65_533 - XMP.length, names = ['tiff:Orientation', 'tiff:ImageWidth', 'tiff:XResolution', 'exif:PixelYDimension'];
  for (const [properties, wrapped] of [['tiff:Orientation="6"', true], [all, true], [all, false], [all.replace('ImageWidth="60"', 'ImageWidth="6"'), false], ['', false]]) {
    const make = length => { const packet = xmp(`${texts}<xmp:Label>${'x'.repeat(length)}</xmp:Label>`, `${TIFF_NAMES} ${properties}`); return wrapped ? packet : bare(packet); }, empty = make(0).length;
    for (let length = 65_100; length <= most; length++) {
      const text = xmpOf(carried(jpeg({ xmp: make(length - empty) }))), read = readXmp(text ?? '');
      expect([read.get('dc:title'), read.get('dc:subject'), read.get('xmp:Label')?.[0].length], `${length}`).toEqual([['Žatva'], ['leto', 'voz'], length - empty]);
      // Right, or not said at all.
      names.forEach((name, index) => expect([undefined, ['1', '40', '200/1', '60'][index]], `${length} ${name}`).toContain(read.get(name)?.[0]));
      if (properties && !properties.includes('Width="6"')) expect(read.get('tiff:Orientation')).toEqual(['1']);
    }
  }
  // The app fills packets to the last byte itself.
  for (const properties of ['', 'tiff:Orientation="1"', all]) {
    const long = written(jpeg({ xmp: xmp('', `${TIFF_NAMES} ${properties}`) }), { ...details, comment: 'Dlhý popis. '.repeat(9000) }), before = readXmp(xmpOf(long)), after = readXmp(xmpOf(carried(long)));
    expect(Buffer.byteLength(xmpOf(long))).toBeGreaterThan(65_450);
    for (const name of ['dc:title', 'dc:description', 'dc:subject', 'Iptc4xmpExt:PersonInImage']) expect(after.get(name), name).toEqual(before.get(name));
  }
});

test('turned: IPTC, comments and the resolution are carried; colour profile, picture list, previews and other segments are not', () => {
  const resource = (id, ...parts) => { const value = Buffer.concat(parts.map(part => Buffer.from(part, 'latin1'))), length = Buffer.alloc(4); length.writeUInt32BE(value.length); return Buffer.concat([Buffer.from([0x38, 0x42, 0x49, 0x4d, id >> 8, id & 255, 0, 0]), length, value, Buffer.alloc(value.length % 2)]); };
  const records = iptc(IPTC_UTF8, [2, 5, 'Žatva'], [2, 90, 'Vzorov']), across = Buffer.from([1, 44, 0, 0, 0, 1, 0, 1]), down = Buffer.from([0, 200, 0, 0, 0, 1, 0, 1]);
  const file = jpegWith(segment(0xe0, 'JFIF\0\x01\x02\x01', Buffer.from([1, 44, 0, 200, 0, 0])), segment(0xe2, 'ICC_PROFILE\0\x01\x01stary'), segment(0xe2, 'MPF\0stary'), segment(0xee, 'Adobe\0stary'),
    segment(0xed, 'Photoshop 3.0\0', resource(0x040c, 'stary'), resource(0x03ed, across, down), resource(0x0404, records), resource(0x040f, 'stary')), segment(0xfe, 'poznamka'));
  const profile = segment(0xe2, 'ICC_PROFILE\0\x01\x01novy'), rest = jpeg(SIDEWAYS).subarray(2), to = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'), profile, rest]);
  const after = carried(file, to), { found } = segments(after);
  expect(found.map(({ marker }) => marker)).toEqual([0xe0, 0xed, 0xfe, 0xe2]);
  expect(after.includes('stary')).toBe(false);
  expect(after.subarray(-profile.length - rest.length).equals(Buffer.concat([profile, rest]))).toBe(true);
  expect([...found[0].body.subarray(7, 12)]).toEqual([1, 0, 200, 1, 44]);
  expect(after.includes(Buffer.concat([down, across]))).toBe(true);
  expect(after.includes(records)).toBe(true);
  expect(readFileMetadata(after)).toEqual({ title: 'Žatva', keywords: [], dpi: { x: 200, y: 300 }, pixels: SIDEWAYS });
});

test('turned: a PNG keeps its texts and resolution, but no hidden EXIF of another program', () => {
  const chunk = (type, body) => { const named = Buffer.from(type + body, 'latin1'), bytes = Buffer.alloc(named.length + 8); bytes.writeUInt32BE(named.length - 4); named.copy(bytes, 4); bytes.writeUInt32BE(crc32(named), named.length + 4); return bytes; };
  const metres = Buffer.from([0, 0, 0x20, 0, 0, 0, 0x10, 0, 1]).toString('latin1'), plain = png();
  const from = Buffer.concat([plain.subarray(0, 33), chunk('iCCP', 'a\0\0x'), chunk('pHYs', metres), chunk('tEXt', 'Title\0Zatva'), ...['exif', 'APP1', 'xmp', 'icc', 'icm', '8bim', 'iptc'].map(name => chunk('tEXt', `Raw profile type ${name}\0abc`)), plain.subarray(33)]), after = carried(from, png(SIDEWAYS)), chunks = chunksOf(after);
  expect(chunks.map(bytes => bytes.toString('latin1', 4, 8))).toEqual(['IHDR', 'pHYs', 'tEXt', 'tEXt', 'IDAT', 'IEND']);
  expect(chunks[3].includes('Raw profile type iptc')).toBe(true);
  expect([chunks[1].readUInt32BE(8), chunks[1].readUInt32BE(12)]).toEqual([0x1000, 0x2000]);
  for (const bytes of chunks) expect(bytes.readUInt32BE(bytes.length - 4)).toBe(crc32(bytes.subarray(4, -4)));
});

test('turned: camera data over several segments stay whole, and those of a cut-off picture are read', () => {
  const maker = Buffer.alloc(90_000, 'výrobca '), block = tiff({ main: { 0x010f: ascii('Vymyslená'), 0x0112: short(6) }, exif: { 0x927c: raw(maker) } });
  // The main directory at the start, as cameras do it.
  const front = Buffer.alloc(8 + 2 + 36 + 4), rows = block.subarray(block.readUInt32LE(4) + 2, block.readUInt32LE(4) + 2 + 36);
  block.copy(front, 0, 0, 4); front.writeUInt32LE(8, 4); front.writeUInt16LE(3, 8); rows.copy(front, 10);
  const moved = Buffer.concat([front, block.subarray(front.length)]), makerAt = front.length;
  moved.writeUInt32LE(block.readUInt32LE(block.readUInt32LE(4) + 2 + 8), 18); // the name's place is the same
  // The Exif directory stood where the main one is now.
  const exifAt = moved.length, all = Buffer.concat([moved, Buffer.from([1, 0, 0x7c, 0x92, 7, 0]), Buffer.alloc(12)]);
  all.writeUInt32LE(1000, exifAt + 6); all.writeUInt32LE(makerAt, exifAt + 10); all.writeUInt32LE(exifAt, 10 + 24 + 8);
  const file = carried(jpegWith(...exifSegments(all))), after = readExif(wholeExif(file));
  expect(segments(file).found).toHaveLength(2);
  expect(numbersOf(after, 'main', 0x0112)).toEqual([1]);
  expect(Buffer.from(entryBytes(after, after.exif.get(0x927c))).equals(all.subarray(makerAt, makerAt + 1000))).toBe(true);
  // From a WebP: a directory that programs would not find is not written.
  expect(carried(webp({ exif: block })).equals(jpeg(SIDEWAYS))).toBe(true);
  expect(readFileMetadata(carried(jpeg({ exif: tiff({ main: { 0x010f: ascii('A') } }) }).subarray(0, -40))).camera).toEqual({ make: 'A' });
});

test('turned: with nothing to carry, or a file that cannot be used, the answer is the picture itself', () => {
  const to = jpeg(SIDEWAYS), exif = tiff({ main: { 0x010f: ascii('A') } });
  for (const from of [jpeg(), png(), webp(), Buffer.alloc(0), Buffer.from('GIF89a'), exif, jpeg({ exif: Buffer.from('nonsense') }), jpeg({ xmp: Buffer.from('nonsense') })]) expect(carryMetadata(from, to, SIDEWAYS)).toBe(to);
  for (const other of [webp(), to.subarray(0, -30), png().subarray(0, 60), Buffer.alloc(0)]) expect(carryMetadata(jpeg({ exif }), other, SIDEWAYS)).toBe(other);
});

test('turned: whatever is damaged, the picture stays the same and is never turned by its metadata', () => {
  const exif = tiff({ main: { 0x010f: ascii('Vymyslená'), 0x0112: short(6), 0x011a: rational([300, 1]), 0x011b: rational([200, 1]) }, exif: { 0x9003: ascii('2020:01:01 10:00:00'), 0xa002: long(60) }, gps: { 1: ascii('N') }, next: 8 });
  const packet = xmp('<dc:title>A</dc:title>', `${TIFF_NAMES} tiff:Orientation="6"`), records = iptc([2, 5, 'A']);
  for (const [make, to] of [[jpeg, jpeg(SIDEWAYS)], [png, png(SIDEWAYS)], [webp, jpeg(SIDEWAYS)]]) {
    const from = make({ exif, xmp: packet, iptc: records }), picture = to[0] === 0xff ? to.subarray(2) : to.subarray(33);
    for (let at = 0; at < from.length; at++) for (const value of [0, 0xff, from[at] ^ 1]) {
      const damaged = Buffer.from(from); damaged[at] = value;
      const after = carried(damaged, to), block = readExif(to[0] === 0xff ? exifOf(after) ?? [] : after.subarray(Math.max(0, after.indexOf('eXIf')) + 4)), orientation = block?.main.get(0x0112);
      expect(after.subarray(-picture.length).equals(picture), `${at}`).toBe(true);
      if (orientation) expect(entryNumber(block, orientation), `${at}`).toBe(1);
    }
  }
});
