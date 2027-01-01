import { test, expect } from '@playwright/test';

const bytes = (...parts) => Buffer.concat(parts.map(part => typeof part === 'string' ? Buffer.from(part, 'latin1') : Buffer.from(part)));
const part = (marker, body) => { const length = body.length + 2; return bytes([0xff, marker, length >> 8, length & 255], body); };
const u16 = value => [value >> 8, value & 255];
const frame = (width, height, marker = 0xc0) => part(marker, bytes([8], u16(height), u16(width), [3]));
const exif = orientation => part(0xe1, bytes('Exif\0\0', 'MM', [0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1], u16(orientation), [0, 0, 0, 0, 0, 0]));
const START = [0xff, 0xd8];
const sizeOf = (page, data) => page.evaluate(async data => (await import('/utils/pictureSize.ts')).pictureSize(new Uint8Array(data)), [...data]);

test('the size stands at the start of the file', async ({ page }) => {
  await page.goto('/');
  const size = { width: 6912, height: 4956 };
  expect(await sizeOf(page, bytes(START, part(0xe0, 'JFIF\0'), frame(6912, 4956)))).toEqual(size);
  expect(await sizeOf(page, bytes(START, [0xff, 0xff], frame(6912, 4956, 0xc2).subarray(1)))).toEqual(size); // progressive, after a fill byte
  // As the browser shows it: turned.
  for (const turned of [6, 8]) expect(await sizeOf(page, bytes(START, exif(turned), frame(6912, 4956)))).toEqual({ width: 4956, height: 6912 });
  for (const upright of [1, 3, 9]) expect(await sizeOf(page, bytes(START, exif(upright), frame(6912, 4956)))).toEqual(size);
});

test('nothing is guessed', async ({ page }) => {
  await page.goto('/');
  const whole = bytes(START, exif(6), part(0xc4, [1, 2, 3]), frame(6912, 4956));
  for (let length = 0; length < whole.length - 1; length += 3) expect(await sizeOf(page, whole.subarray(0, length)), `${length} bytes`).toBeNull();
  for (const other of [bytes('GIF89a'), bytes(START, frame(0, 10)), bytes(START, [0xff, 0xda, 0, 2], frame(5, 5)), bytes(START, [1, 2, 3, 4, 5, 6])]) expect(await sizeOf(page, other)).toBeNull();
});

test('it is what the browser finds', async ({ page }) => {
  await page.goto('/');
  for (const type of ['image/jpeg', 'image/png']) {
    const found = await page.evaluate(async type => {
      const canvas = document.createElement('canvas'); canvas.width = 321; canvas.height = 123; canvas.getContext('2d').fillRect(0, 0, 9, 9);
      const { pictureSize } = await import('/utils/pictureSize.ts');
      return pictureSize(new Uint8Array(await (await fetch(canvas.toDataURL(type))).arrayBuffer()));
    }, type);
    expect(found, type).toEqual({ width: 321, height: 123 });
  }
});
