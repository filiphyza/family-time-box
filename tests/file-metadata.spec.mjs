import { test, expect } from '@playwright/test';
import { ascii, iptc, IPTC_UTF8, jpeg, loadSource, long, png, rational, raw, short, tiff, webp, windowsText, xmp, xmpList } from './metadata-files.mjs';

const { readFileMetadata } = await loadSource('utils/fileMetadata.ts');
const { readExif } = await loadSource('utils/exif.ts');
const { readXmp } = await loadSource('utils/xmp.ts');

const TITLE = 'Žatva v Ľubošovciach', COMMENT = 'Leto 1975 – ťažký deň, ďalší voz', KEYWORDS = ['Miesto: Vymyslená Lúka', 'pôvodný sken: img100'];
const texts = { title: TITLE, comment: COMMENT, keywords: KEYWORDS };
const windows = { 0x9c9b: windowsText(TITLE), 0x9c9c: windowsText(COMMENT), 0x9c9e: windowsText(KEYWORDS.join(';')) };
const packet = xmp(xmpList('dc:title', 'Alt', TITLE) + xmpList('dc:description', 'Alt', COMMENT) + xmpList('dc:subject', 'Bag', ...KEYWORDS));
const camera = { 0x010f: ascii('Vymyslená'), 0x0110: ascii('Model 1') };
const cp1250 = text => Buffer.from([...text].map(letter => ({ Ž: 0x8e, ť: 0x9d, á: 0xe1, š: 0x9a, ľ: 0xbe, ž: 0x9e })[letter] ?? letter.charCodeAt(0)));

for (const little of [true, false]) test(`TIFF, ${little ? 'little' : 'big'} endian: title, comment, author, subject, keywords and size`, () => {
  const file = tiff({ little, main: { ...windows, 0x0100: long(1535), 0x0101: short(1063), 0x0131: ascii('Skener 2; metadata'), 0x9c9d: windowsText('Eva Vzorová'), 0x9c9f: windowsText('Námet') } });
  expect(readFileMetadata(file)).toStrictEqual({ ...texts, author: 'Eva Vzorová', subject: 'Námet', software: 'Skener 2; metadata', pixels: { width: 1535, height: 1063 } });
});

test('a TIFF with XMP and IPTC in its own tags', () => {
  expect(readFileMetadata(tiff({ main: { 700: raw(packet, 1) } }))).toEqual(texts);
  expect(readFileMetadata(tiff({ main: { 33723: raw(iptc(IPTC_UTF8, [2, 5, TITLE])) } }))).toEqual({ title: TITLE, keywords: [] });
});

test('JPEG with EXIF only, XMP only and IPTC only', () => {
  const pixels = { width: 60, height: 40 };
  expect(readFileMetadata(jpeg({ exif: tiff({ main: windows }) }))).toEqual({ ...texts, pixels });
  expect(readFileMetadata(jpeg({ xmp: packet }))).toEqual({ ...texts, pixels });
  expect(readFileMetadata(jpeg({ iptc: iptc(IPTC_UTF8, [2, 5, TITLE], [2, 120, COMMENT], ...KEYWORDS.map(word => [2, 25, word]), [2, 80, 'Eva Vzorová']) })))
    .toEqual({ ...texts, author: 'Eva Vzorová', pixels });
});

test('IPTC without a character set: UTF-8 when it is valid, otherwise Central European', () => {
  expect(readFileMetadata(jpeg({ iptc: iptc([2, 5, 'Žatva'], [2, 120, cp1250('Žatva, ťažká, naša, ľan')]) }))).toMatchObject({ title: 'Žatva', comment: 'Žatva, ťažká, naša, ľan' });
  // Declared UTF-8 that was cut inside a letter keeps its other letters.
  expect(readFileMetadata(jpeg({ iptc: iptc(IPTC_UTF8, [2, 120, Buffer.from('Žatva á').subarray(0, -1)]) })).comment).toBe('Žatva \uFFFD');
});

test("Windows' texts win over XMP, XMP over IPTC, and those over the EXIF descriptions", () => {
  const exif = main => tiff({ main: { 0x010e: ascii('Popis'), ...main }, exif: { 0x9286: raw(Buffer.from('ASCII\0\0\0Poznámka')) } });
  const other = xmp(xmpList('dc:description', 'Alt', 'Z XMP')), records = iptc(IPTC_UTF8, [2, 120, 'Z IPTC']);
  const comment = file => readFileMetadata(jpeg(file)).comment;
  expect(comment({ exif: exif({ 0x9c9c: windowsText('Z Windows') }), xmp: other, iptc: records })).toBe('Z Windows');
  expect(comment({ exif: exif(), xmp: other, iptc: records })).toBe('Z XMP');
  expect(comment({ exif: exif(), iptc: records })).toBe('Z IPTC');
  expect(comment({ exif: exif() })).toBe('Poznámka');
  expect(comment({ exif: tiff({ main: { 0x010e: ascii('Popis') } }) })).toBe('Popis');
  expect(comment({ exif: exif({ 0x9c9c: windowsText('') }) })).toBe('Poznámka');
});

test('a title that Windows also wrote as the description is not a comment', () => {
  const file = jpeg({ exif: tiff({ main: { 0x010e: ascii(TITLE), 0x9c9b: windowsText(TITLE) } }), xmp: xmp(xmpList('dc:title', 'Alt', TITLE) + xmpList('dc:description', 'Alt', TITLE)) });
  expect(readFileMetadata(file)).toEqual({ title: TITLE, keywords: [], pixels: { width: 60, height: 40 } });
});

test('a UserComment in UTF-16 in either byte order, whatever its first letter', () => {
  const le = Buffer.from('Škôlka 1975', 'utf16le'), be = Buffer.from(le).swap16();
  for (const text of [le, be]) expect(readFileMetadata(tiff({ exif: { 0x9286: raw(Buffer.concat([Buffer.from('UNICODE\0'), text])) } })).comment).toBe('Škôlka 1975');
});

test('keywords of all sources come once, in order', () => {
  const file = jpeg({ exif: tiff({ main: { 0x9c9e: windowsText('leto; Miesto: Lúka;;leto') } }), xmp: xmp(xmpList('dc:subject', 'Bag', 'Miesto: Lúka', 'voz')), iptc: iptc([2, 25, 'voz'], [2, 25, 'žatva']) });
  expect(readFileMetadata(file).keywords).toEqual(['leto', 'Miesto: Lúka', 'voz', 'žatva']);
});

test('time, camera and GPS only with a camera maker', () => {
  const exif = { 0x9003: ascii('2004:07:23 18:05:09') };
  const gps = { 1: ascii('S'), 2: rational([33, 1], [30, 1], [0, 1]), 3: ascii('W'), 4: rational([70, 1], [3950, 100], [36, 1]) };
  expect(readFileMetadata(tiff({ main: { 0x0110: ascii('Skener') }, exif, gps }))).toEqual({ keywords: [] });
  const read = readFileMetadata(jpeg({ exif: tiff({ little: false, main: camera, exif, gps }) }));
  expect(read).toMatchObject({ taken: '2004-07-23T18:05:09', camera: { make: 'Vymyslená', model: 'Model 1' } });
  expect(read.gps.latitude).toBeCloseTo(-33.5, 6);
  expect(read.gps.longitude).toBeCloseTo(-70.668333, 6);
});

test('an impossible time or position is left out', () => {
  for (const time of ['0000:00:00 00:00:00', '2004:02:30 10:00:00', '2004:07:23 25:00:00', '    :  :     :  :  ']) {
    expect(readFileMetadata(tiff({ main: camera, exif: { 0x9003: ascii(time) } })).taken).toBeUndefined();
  }
  const position = (ref, ...latitude) => readFileMetadata(tiff({ main: camera, gps: { 1: ascii(ref), 2: rational(...latitude), 3: ascii('E'), 4: rational([17, 1], [0, 1], [0, 1]) } })).gps;
  expect(position('N', [48, 1], [0, 1], [0, 1])).toEqual({ latitude: 48, longitude: 17 });
  expect(position('N', [0, 0], [0, 0], [0, 0])).toBeUndefined();
  expect(position('N', [91, 1], [0, 1], [0, 1])).toBeUndefined();
  expect(position('?', [48, 1], [0, 1], [0, 1])).toBeUndefined();
});

test('the resolution is the same per inch, per centimetre and per metre', () => {
  const resolution = (value, unit) => tiff({ main: { 0x011a: rational([value, 1]), 0x011b: rational([value, 1]), 0x0128: short(unit) } });
  for (const file of [resolution(300, 2), resolution(118, 3), jpeg({ perInch: 300 }), png({ perMetre: 11811 })]) {
    const { dpi } = readFileMetadata(file);
    expect(Math.abs(dpi.x - 300)).toBeLessThan(1);
    expect(Math.abs(dpi.y - 300)).toBeLessThan(1);
  }
  expect(readFileMetadata(resolution(300, 1)).dpi).toBeUndefined();
  expect(readFileMetadata(resolution(0, 2)).dpi).toBeUndefined();
});

test('PNG and WebP: EXIF, XMP and size', () => {
  const words = xmp(xmpList('dc:subject', 'Bag', ...KEYWORDS)), exif = tiff({ main: { 0x9c9b: windows[0x9c9b], 0x9c9c: windows[0x9c9c] } });
  for (const file of [png, webp]) {
    expect(readFileMetadata(file({ exif, xmp: words, width: 700, height: 500 }))).toEqual({ ...texts, pixels: { width: 700, height: 500 } });
    expect(readFileMetadata(file())).toEqual({ keywords: [], pixels: { width: 60, height: 40 } });
  }
});

test('XMP: attributes, lists, the default language, entities and other prefixes', () => {
  const read = readXmp(xmp(`<dc:title><rdf:Alt><rdf:li xml:lang="en">Harvest</rdf:li><rdf:li xml:lang='x-default'>Žatva &amp; voz &#x17E;&#382; &lt;3 &#x110000;</rdf:li></rdf:Alt></dc:title>
    ${xmpList('dc:creator', 'Seq', 'Eva Vzorová', '<![CDATA[Ján & syn]]>')}<!-- <dc:rights>nie</dc:rights> --><photoshop:City xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">Lúka</photoshop:City>
    <a:Regions xmlns:a="urn:x"><rdf:Description a:Name="nie"><a:List><rdf:Bag><rdf:li>nie</rdf:li></rdf:Bag></a:List></rdf:Description></a:Regions>`,
    `xmlns:old="http://ns.adobe.com/xap/1.0/" old:CreatorTool='Program "A" > B'`).toString());
  expect(Object.fromEntries(read)).toEqual({ 'dc:title': ['Žatva & voz žž <3'], 'dc:creator': ['Eva Vzorová', 'Ján & syn'], 'photoshop:City': ['Lúka'], 'xmp:CreatorTool': ['Program "A" > B'] });
  expect(readFileMetadata(jpeg({ xmp: xmp('', 'dc:title="Žatva" dc:description="Voz"') }))).toMatchObject({ title: 'Žatva', comment: 'Voz' });
});

test('the EXIF block keeps its own bytes and where each value stands', () => {
  const bytes = tiff({ little: false, main: windows, exif: { 0x9003: ascii('2004:07:23 18:05:09') }, next: 8 });
  const block = readExif(Buffer.concat([Buffer.alloc(5), bytes]).subarray(5));
  expect(block).toMatchObject({ littleEndian: false, next: 8 });
  expect(Buffer.from(block.bytes)).toEqual(bytes);
  const { type, count, offset } = block.main.get(0x9c9b);
  expect([type, count]).toEqual([1, (TITLE.length + 1) * 2]);
  expect(bytes.subarray(offset, offset + count).toString('utf16le')).toBe(`${TITLE}\0`);
  expect(block.exif.get(0x9003).count).toBe(20);
  expect(block.gps).toBeUndefined();
});

const full = () => ({ exif: tiff({ main: { ...windows, ...camera, 0x011a: rational([300, 1]) }, exif: { 0x9003: ascii('2004:07:23 18:05:09') }, gps: { 1: ascii('N'), 2: rational([48, 1], [0, 1], [0, 1]) } }), xmp: packet, iptc: iptc([2, 5, TITLE]) });
const quick = (bytes, read = readFileMetadata) => {
  const start = performance.now(), result = read(bytes);
  expect(performance.now() - start).toBeLessThan(1000);
  return result;
};

test('a file cut anywhere is read as far as it goes', () => {
  const { exif, ...rest } = full();
  for (const file of [tiff({ main: { ...windows, 700: raw(rest.xmp), 33723: raw(rest.iptc) }, exif: {}, gps: {} }), jpeg(full()), png(full()), webp(full())]) {
    for (let end = 0; end < file.length; end += 64) expect(Array.isArray(quick(file.subarray(0, end)).keywords)).toBe(true);
  }
  const cut = jpeg({ exif, xmp: rest.xmp });
  expect(readFileMetadata(cut.subarray(0, exif.length + 40))).toMatchObject(texts);
  for (const junk of [Buffer.from('GIF89a'), Buffer.alloc(100), undefined]) expect(readFileMetadata(junk)).toEqual({ keywords: [] });
});

test('offsets and counts beyond the end are left out, whatever stands there', () => {
  const file = full().exif;
  for (let at = 4; at + 4 <= file.length; at += 2) for (const value of [0xffffffff, file.length - 1]) {
    const broken = Buffer.from(file);
    broken.writeUInt32LE(value, at);
    expect(Array.isArray(quick(broken).keywords)).toBe(true);
  }
  const far = tiff({ main: { 0x9c9b: [1, 0xfffffff0, () => Buffer.alloc(8)], 0x9c9c: windowsText('Zostane') } });
  expect(readFileMetadata(far)).toEqual({ comment: 'Zostane', keywords: [] });
});

test('directories that point to themselves or to each other end', () => {
  const self = tiff({ main: { 0x8769: long(8), 0x8825: long(8), 0x9c9b: windowsText('Kruh') }, next: 8 });
  expect(quick(self)).toEqual({ title: 'Kruh', keywords: [] });
  const { exif, gps, next } = quick(self, readExif);
  expect([exif, gps, next]).toEqual([undefined, undefined, 0]);
  expect(quick(tiff({ main: { 0x9c9b: windowsText('Kruh') }, exif: { 0x8769: long(8) } }))).toEqual({ title: 'Kruh', keywords: [] });
});

test('long nonsense texts do not take long', () => {
  const many = 1_000_000;
  for (const text of ['<'.repeat(many), '<!--'.repeat(many / 4), '<a '.repeat(many / 3), `<${'a'.repeat(many)}>`, `<a ${'b'.repeat(many)}>`, `<a ${'='.repeat(many)}>`, `<a ${'b="'.repeat(many / 3)}>`, '<a>'.repeat(many / 3), '&'.repeat(many), `<a${' '.repeat(many)}`]) {
    quick(xmp(`<dc:title>${text}`).toString(), readXmp);
    quick(xmp(text).toString(), readXmp);
  }
  quick(tiff({ main: { 0x9c9c: raw(Buffer.concat([Buffer.alloc(many * 2), Buffer.from('a\0')]), 1), 0x9c9e: windowsText(';'.repeat(many)), 33723: raw(Buffer.from('\x1c\x02\x19\0\0'.repeat(many / 2))) } }));
});

test('the browser reads the same as Node', async ({ page }) => {
  await page.goto('/');
  const file = jpeg({ ...full(), iptc: iptc([2, 25, cp1250('Žatva')]) });
  const read = await page.evaluate(async bytes => (await import('/utils/fileMetadata.ts')).readFileMetadata(new Uint8Array(bytes)), [...file]);
  expect(read).toEqual(readFileMetadata(file));
  expect(read).toMatchObject({ ...texts, keywords: [...KEYWORDS, 'Žatva'] });
});
