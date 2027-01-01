import { big, EXIF_HEADER, startsWith } from './fileMetadata';
import { entryNumber, readExif } from './exif';

const ORIENTATION = 0x0112;
/** The frame headers of a JPEG. Between them are the tables DHT, JPG and DAC. */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
const known = (width: number, height: number) => width > 0 && height > 0 ? { width, height } : null;

const jpegSize = (bytes: Uint8Array) => {
  let turned = false;
  for (let at = 2; at + 4 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; } // a fill byte
    const end = at + 2 + big(bytes, at + 2, 2);
    if (marker === 0xda || end > bytes.length) return null; // the pixels, or the rest is not there yet
    const part = bytes.subarray(at + 4, end);
    if (isFrame(marker)) {
      if (part.length < 5) return null;
      const height = big(part, 1, 2), width = big(part, 3, 2);
      return turned ? known(height, width) : known(width, height);
    }
    if (marker === 0xe1 && startsWith(part, EXIF_HEADER)) {
      const exif = readExif(part.subarray(EXIF_HEADER.length)), orientation = exif && entryNumber(exif, exif.main.get(ORIENTATION));
      turned = Boolean(orientation && orientation >= 5 && orientation <= 8);
    }
    at = end;
  }
  return null;
};
const pngSize = (bytes: Uint8Array) => {
  for (let at = 8; at + 8 <= bytes.length; at += 12 + big(bytes, at, 4)) {
    if (startsWith(bytes, 'eXIf', at + 4)) return null; // may be turned
    if (startsWith(bytes, 'IDAT', at + 4)) return known(big(bytes, 16, 4), big(bytes, 20, 4));
  }
  return null;
};

/** Width and height as the browser shows the picture, from the first bytes of its file. Null when they do not tell for certain: more bytes may, or the picture has to be opened. */
export const pictureSize = (bytes: Uint8Array): { width: number; height: number } | null =>
  startsWith(bytes, '\xff\xd8') ? jpegSize(bytes) : startsWith(bytes, '\x89PNG\r\n\x1a\n') ? pngSize(bytes) : null;
