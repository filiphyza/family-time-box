import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { build } from 'esbuild';

/** A source file with everything it imports, for tests that run it in Node. */
export async function loadSource(file, platform = 'neutral') {
  const { outputFiles: [{ text }] } = await build({ entryPoints: [fileURLToPath(new URL(`../${file}`, import.meta.url))], bundle: true, write: false, platform, format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
}

const u16 = (value, little = false) => { const bytes = Buffer.alloc(2); little ? bytes.writeUInt16LE(value) : bytes.writeUInt16BE(value); return bytes; };
const u32 = (value, little = false) => { const bytes = Buffer.alloc(4); little ? bytes.writeUInt32LE(value) : bytes.writeUInt32BE(value); return bytes; };

// One value of a TIFF directory: [type, count, bytes for a byte order].
export const windowsText = text => [1, Buffer.byteLength(`${text}\0`, 'utf16le'), () => Buffer.from(`${text}\0`, 'utf16le')];
export const raw = (bytes, type = 7) => [type, bytes.length, () => Buffer.from(bytes)];
export const ascii = text => raw(Buffer.from(`${text}\0`), 2);
export const short = (...values) => [3, values.length, little => Buffer.concat(values.map(value => u16(value, little)))];
export const long = (...values) => [4, values.length, little => Buffer.concat(values.map(value => u32(value, little)))];
export const rational = (...values) => [5, values.length, little => Buffer.concat(values.flatMap(([top, bottom]) => [u32(top, little), u32(bottom, little)]))];

/** A TIFF or EXIF block. The main directory comes last, as in large scans. */
export function tiff({ main = {}, exif, gps, little = true, next = 0 }) {
  let file = Buffer.concat([Buffer.from(little ? 'II' : 'MM'), u16(42, little), u32(0, little)]);
  const directory = (entries, following = 0) => {
    const start = file.length, tags = Object.entries(entries).sort(([a], [b]) => a - b);
    let position = start + 2 + tags.length * 12 + 4;
    const values = [], rows = tags.map(([tag, [type, count, bytes]]) => {
      const value = bytes(little), row = [u16(Number(tag), little), u16(type, little), u32(count, little)];
      if (value.length <= 4) return Buffer.concat([...row, value, Buffer.alloc(4 - value.length)]);
      const padded = Buffer.concat([value, Buffer.alloc(value.length % 2)]);
      row.push(u32(position, little)); values.push(padded); position += padded.length;
      return Buffer.concat(row);
    });
    file = Buffer.concat([file, u16(tags.length, little), ...rows, u32(following, little), ...values]);
    return start;
  };
  const pointers = {};
  if (exif) pointers[0x8769] = long(directory(exif));
  if (gps) pointers[0x8825] = long(directory(gps));
  u32(directory({ ...main, ...pointers }, next), little).copy(file, 4);
  return file;
}

export const xmp = (properties, attributes = '') => Buffer.from(`<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ${attributes}>${properties}</rdf:Description>
</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`);
export const xmpList = (name, kind, ...values) => `<${name}><rdf:${kind}>${values.map(value => `<rdf:li>${value}</rdf:li>`).join('')}</rdf:${kind}></${name}>`;

/** IPTC records: [record, dataset, text or bytes]. */
export const iptc = (...records) => Buffer.concat(records.flatMap(([record, dataset, value]) => {
  const bytes = Buffer.from(value);
  return [Buffer.from([0x1c, record, dataset]), u16(bytes.length), bytes];
}));
export const IPTC_UTF8 = [1, 90, '\x1b%G'];

const segment = (marker, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]); };
const EXIF = Buffer.from('Exif\0\0');

export function jpeg({ exif, xmp, iptc, perInch, width = 60, height = 40 } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (perInch) parts.push(segment(0xe0, Buffer.from('JFIF\0\x01\x02\x01'), u16(perInch), u16(perInch), Buffer.alloc(2)));
  if (exif) parts.push(segment(0xe1, EXIF, exif));
  if (xmp) parts.push(segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0'), xmp));
  // Another resource with a name of odd length stands before the texts.
  if (iptc) parts.push(segment(0xed, Buffer.from('Photoshop 3.0\0'), Buffer.from('8BIM\x04\x25\x03abc'), u32(3), Buffer.alloc(4),
    Buffer.from('8BIM\x04\x04\0\0'), u32(iptc.length), iptc, Buffer.alloc(iptc.length % 2)));
  parts.push(segment(0xc0, Buffer.from([8]), u16(height), u16(width), Buffer.from([1, 1, 0x11, 0])), segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.alloc(200, 0x55), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

export function png({ exif, xmp, perMetre, width = 60, height = 40 } = {}) {
  const chunk = (type, ...parts) => { const body = Buffer.concat([Buffer.from(type), ...parts]); return Buffer.concat([u32(body.length - 4), body, u32(crc32(body))]); };
  const parts = [Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', u32(width), u32(height), Buffer.from([8, 0, 0, 0, 0]))];
  if (perMetre) parts.push(chunk('pHYs', u32(perMetre), u32(perMetre), Buffer.from([1])));
  if (xmp) parts.push(chunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), xmp));
  parts.push(chunk('IDAT', Buffer.alloc(100)));
  if (exif) parts.push(chunk('eXIf', exif)); // may also follow the picture
  return Buffer.concat([...parts, chunk('IEND')]);
}

export function webp({ exif, xmp, width = 60, height = 40 } = {}) {
  const u24 = value => u32(value, true).subarray(0, 3);
  const chunk = (type, body) => Buffer.concat([Buffer.from(type), u32(body.length, true), body, Buffer.alloc(body.length % 2)]);
  const parts = [Buffer.from('WEBP'), chunk('VP8X', Buffer.concat([Buffer.alloc(4), u24(width - 1), u24(height - 1)])), chunk('VP8L', Buffer.alloc(51))];
  if (exif) parts.push(chunk('EXIF', Buffer.concat([EXIF, exif])));
  if (xmp) parts.push(chunk('XMP ', xmp));
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length, true), body]);
}
