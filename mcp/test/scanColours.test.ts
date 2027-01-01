import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import UTIF from 'utif2';
import jpeg from 'jpeg-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareUploadFile, prepareUploadPages } from '../src/upload';
import { decodeFirstTiffPage } from '../../utils/tiffPages';
import { curv, iccProfile, srgbCurve } from './iccProfile';

const ICC = 34675;
(UTIF as any)._types.basic.rest[ICC] = 7;
/** A 16×16 TIFF of one colour. */
const tiff = (colour: number[], profile?: Buffer) => Buffer.from(UTIF.encodeImage(
  new Uint8Array(Array.from({ length: 256 }, () => colour).flat()), 16, 16, (profile ? { [`t${ICC}`]: Array.from(profile) } : {}) as UTIF.IFD));
const decoded = (colour: number[], profile?: Buffer) => {
  const file = tiff(colour, profile);
  return Array.from(decodeFirstTiffPage(UTIF as any, file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer).rgba.slice(0, 4));
};
const SCANNER = iccProfile(curv(1.8));

describe('colours of a scan', () => {
  it('follow the brightness curve of the scanner', () => {
    expect(decoded([128, 128, 128, 255], SCANNER)).toEqual([146, 146, 146, 255]);
    expect(decoded([64, 128, 192, 255], SCANNER)).toEqual([81, 146, 203, 255]);
  });
  it('keep black, white and transparency', () => {
    expect(decoded([0, 0, 0, 255], SCANNER)).toEqual([0, 0, 0, 255]);
    expect(decoded([255, 255, 255, 128], SCANNER)).toEqual([255, 255, 255, 128]);
  });
  it('stay as they are without a profile, or with the one of the web', () => {
    expect(decoded([64, 128, 192, 255])).toEqual([64, 128, 192, 255]);
    expect(decoded([64, 128, 192, 255], iccProfile(srgbCurve()))).toEqual([64, 128, 192, 255]);
  });
  it('follow a curve given as a table, and a linear one', () => {
    expect(decoded([128, 128, 128, 255], iccProfile(curv(0, 0.5, 1)))).toEqual([188, 188, 188, 255]);
    expect(decoded([128, 128, 128, 255], iccProfile(curv()))).toEqual([188, 188, 188, 255]);
  });
  it('follow the profile of a grey scan', () => {
    expect(decoded([128, 128, 128, 255], iccProfile(curv(1.8), 'GRAY'))).toEqual([146, 146, 146, 255]);
  });
  it('follow other primaries', () => {
    const swapped = Buffer.from(SCANNER); // red and green change places
    swapped.write('gXYZ', 132); swapped.write('rXYZ', 144);
    const [red, green, blue] = decoded([255, 0, 0, 255], swapped);
    expect(red).toBeLessThan(3); expect(green).toBeGreaterThan(252); expect(blue).toBeLessThan(3);
  });
  it('stay as they are with a profile that cannot be used, and the scan is still read', () => {
    for (const profile of [iccProfile(curv(1.8), 'CMYK'), SCANNER.subarray(0, 200), Buffer.from('no profile'), iccProfile(Buffer.from('mft2 and more'))]) {
      expect(decoded([64, 128, 192, 255], profile)).toEqual([64, 128, 192, 255]);
    }
  });
});

describe('the connector', () => {
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'ftb-colours-')); });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  it('stores photos and document pages with the colours of the scan', async () => {
    const file = path.join(dir, 'scan.tif');
    await writeFile(file, tiff([128, 128, 128, 255], SCANNER));
    for (const { bytes } of [await prepareUploadFile(file), ...await prepareUploadPages(file)]) expect(jpeg.decode(bytes).data[0]).toBeCloseTo(146, -0.5);
  });
});
