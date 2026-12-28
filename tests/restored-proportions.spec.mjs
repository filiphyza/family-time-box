import { test, expect } from '@playwright/test';
import { restoredImage } from './ai-request-fixtures.mjs';

// A 600×900 scan: white paper with the picture (500×520) in the middle and Anna's red "face" in it.
const SCAN = { width: 600, height: 900 };
const PICTURE = { x: 40, y: 150, width: 500, height: 520 };
const FACE = { x: 190, y: 300 }; // in the scan, px
const TAG = { id: 'anna-face', name: 'Anna', x: FACE.x / SCAN.width * 100, y: FACE.y / SCAN.height * 100 };

/** Draws the scan and what a model returns for it: `part` of the scan, stretched to `size`. */
const draw = (page, options) => page.evaluate(async ({ SCAN, PICTURE, FACE, part, size, unrelated = false, painted = false }) => {
  const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
  const scan = canvas(SCAN.width, SCAN.height), context = scan.getContext('2d');
  const paint = seed => {
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    context.fillStyle = '#f4f2ee'; context.fillRect(0, 0, SCAN.width, SCAN.height);
    context.save();
    context.beginPath(); context.rect(PICTURE.x, PICTURE.y, PICTURE.width, PICTURE.height); context.clip();
    context.fillStyle = '#666'; context.fillRect(0, 0, SCAN.width, SCAN.height);
    for (let index = 0; index < 60; index++) {
      const shade = Math.round(random() * 220);
      context.fillStyle = `rgb(${shade},${shade},${shade})`;
      context.fillRect(PICTURE.x + random() * 480, PICTURE.y + random() * 500, 20 + random() * 110, 20 + random() * 110);
    }
    context.fillStyle = '#ff0000'; context.beginPath(); context.arc(FACE.x, FACE.y, 26, 0, 7); context.fill();
    context.restore();
  };
  paint(7);
  const original = scan.toDataURL();
  if (unrelated) paint(4242);
  if (painted) { // the model continued the picture over the paper around it
    context.save();
    context.beginPath(); context.rect(0, 0, SCAN.width, SCAN.height); context.rect(PICTURE.x, PICTURE.y, PICTURE.width, PICTURE.height); context.clip('evenodd');
    context.fillStyle = '#555'; context.fillRect(0, 0, SCAN.width, SCAN.height);
    for (let at = 0; at < 90; at++) { context.fillStyle = `hsl(0 0% ${at * 37 % 90}%)`; context.fillRect(at * 97 % 600, at * 211 % 900, 70, 50); }
    context.restore();
  }
  const result = canvas(size.width, size.height), output = result.getContext('2d');
  output.filter = 'contrast(1.2)'; // a restoration changes the tones too
  output.drawImage(scan, part.x, part.y, part.width, part.height, 0, 0, size.width, size.height);
  return { original, restored: result.toDataURL().split(',')[1] };
}, { SCAN, PICTURE, FACE, ...options });

async function open(page, options, photo = {}) {
  await page.goto('/');
  const images = await draw(page, options);
  await page.evaluate(async ({ original, photo }) => {
    localStorage.setItem('ancestry-lens-gemini-key', 'test-key');
    const { storageService } = await import('/services/storageService.ts');
    await storageService.savePhoto({ id: 'scan', fileName: 'scan.png', uploadDate: 1, description: 'Anna at home', location: '', dateOfPhoto: '1967',
      people: ['Anna'], tags: [], isRestoring: false, originalUrl: original, ...photo });
  }, { original: images.original, photo: { faceTags: [TAG], ...photo } });
  await page.reload();
  await page.route('https://generativelanguage.googleapis.com/**', route => route.fulfill({ json: restoredImage(images.restored) }));
  await page.getByRole('img', { name: 'Anna at home', exact: true }).click();
  return { editor: page.getByRole('dialog', { name: 'Photo Details', exact: true }), ...images };
}
const restore = async editor => {
  await editor.getByRole('button', { name: /^(Re-)?Restore$/ }).click();
  await expect(editor.getByRole('button', { name: 'Re-Restore', exact: true })).toBeEnabled();
  await expect(editor.getByText('Restored by Gemini', { exact: true })).toBeVisible();
};
const stored = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos())[0];
});
const sizeOf = (page, source) => page.evaluate(async source => {
  const bitmap = await createImageBitmap(await (await fetch(source)).blob());
  return { width: bitmap.width, height: bitmap.height };
}, source);
/** Where the red face is in a shown picture, and how much wider than tall it looks. In screen pixels. */
const redFace = image => image.evaluate(async element => {
  await element.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: element.naturalWidth, height: element.naturalHeight });
  const context = canvas.getContext('2d'); context.drawImage(element, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let left = Infinity, right = 0, top = Infinity, bottom = 0;
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const at = (y * canvas.width + x) * 4;
    if (data[at] > 200 && data[at + 1] < 60 && data[at + 2] < 60) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  }
  const box = element.getBoundingClientRect(), style = getComputedStyle(element);
  const border = parseFloat(style.borderLeftWidth) || 0;
  return {
    x: box.left + border + (left + right + 1) / 2 / canvas.width * (box.width - 2 * border),
    y: box.top + border + (top + bottom + 1) / 2 / canvas.height * (box.height - 2 * border),
    shape: (right - left + 1) / (bottom - top + 1),
  };
});
const center = async locator => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
const expectOnFace = async (mark, image) => {
  await expect.poll(async () => {
    const [at, face] = [await center(mark), await redFace(image)];
    return Math.hypot(at.x - face.x, at.y - face.y);
  }).toBeLessThan(4);
};
const dot = editor => editor.getByRole('button', { name: /^Show name: Anna/ });
const mainView = editor => editor.getByRole('img', { name: 'Main view' });
const CROPPED = { part: PICTURE, size: { width: 800, height: 1000 } }; // the border is gone, the picture stretched to 4:5

test('a stretched restoration gets its proportions back and the tag stays on the face', async ({ page }, testInfo) => {
  const { editor } = await open(page, CROPPED);
  await expectOnFace(dot(editor), mainView(editor));
  await restore(editor);
  const photo = await stored(page);
  const size = await sizeOf(page, photo.restoredUrl);
  expect(size.width / size.height / (PICTURE.width / PICTURE.height)).toBeCloseTo(1, 2);
  expect((await redFace(mainView(editor))).shape).toBeCloseTo(1, 1);
  await page.screenshot({ path: testInfo.outputPath('restored-tag.png') });
  await expectOnFace(dot(editor), mainView(editor));
  expect(photo.faceTags).toEqual([TAG]); // tags keep describing the original scan
  // The original, and back.
  const toggle = editor.getByTitle('Toggle Original/Restored');
  await toggle.click();
  await expectOnFace(dot(editor), mainView(editor));
  await toggle.click();
  // Also after a reload, in the viewer.
  await page.goto('/');
  await page.getByRole('img', { name: 'Anna at home', exact: true }).click();
  await expectOnFace(dot(editor), mainView(editor));
});

test('a restoration that was not stretched is stored as it came', async ({ page }) => {
  const { editor, restored } = await open(page, { part: { x: 0, y: 0, ...SCAN }, size: { width: 800, height: 1200 } });
  await restore(editor);
  const photo = await stored(page);
  expect(photo.restoredUrl).toBe(`data:image/png;base64,${restored}`);
  expect(photo.restoredFrame).toBeUndefined();
  await expectOnFace(dot(editor), mainView(editor));
});

test('a result that cannot be matched to the scan is kept unchanged', async ({ page }) => {
  const { editor, restored } = await open(page, { ...CROPPED, unrelated: true });
  await restore(editor);
  const photo = await stored(page);
  expect(photo.restoredUrl).toBe(`data:image/png;base64,${restored}`);
  expect(photo.restoredFrame).toBeUndefined();
});

test('a border that was painted over is no crop, and nothing is stretched', async ({ page }) => {
  const { editor, restored } = await open(page, { part: { x: 0, y: 0, ...SCAN }, size: { width: 800, height: 1200 }, painted: true });
  await restore(editor);
  const photo = await stored(page);
  expect(photo.restoredUrl).toBe(`data:image/png;base64,${restored}`);
  expect(photo.restoredFrame).toBeUndefined();
});

test('a face tagged on the restored photo is stored for the original scan', async ({ page }) => {
  const { editor } = await open(page, CROPPED, { faceTags: [], people: [] });
  await restore(editor);
  await editor.getByRole('button', { name: 'Tag People', exact: true }).click();
  const face = await redFace(mainView(editor));
  await page.mouse.click(face.x, face.y);
  await editor.getByTestId('name-face').getByRole('combobox').fill('Anna');
  await editor.getByTestId('name-face').getByRole('combobox').press('Enter');
  await expect.poll(async () => (await stored(page)).faceTags.length).toBe(1);
  const [tag] = (await stored(page)).faceTags;
  expect(tag.x).toBeCloseTo(TAG.x, 0);
  expect(tag.y).toBeCloseTo(TAG.y, 0);
  await expectOnFace(dot(editor), mainView(editor));
});

test('the viewer shows the name under the face of the restored photo', async ({ page }) => {
  const { editor } = await open(page, CROPPED);
  await restore(editor);
  await page.goto('/');
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: 'Slideshow', exact: true });
  await viewer.getByRole('button', { name: 'Show people', exact: true }).click();
  const mark = viewer.getByRole('list', { name: 'People in this photo' }).locator('li > span[aria-hidden]').first();
  await expectOnFace(mark, viewer.locator('img').first());
});

test('removing the enhanced version, or replacing the scan, forgets the frame', async ({ page }) => {
  const { editor } = await open(page, CROPPED);
  await restore(editor);
  expect((await stored(page)).restoredFrame).toBeTruthy();
  page.on('dialog', dialog => dialog.accept());
  await editor.getByRole('button', { name: 'Remove enhanced version', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: 'Enhanced version removed' })).toBeVisible();
  expect((await stored(page)).restoredFrame).toBeUndefined();
  await expectOnFace(dot(editor), mainView(editor));
  await restore(editor);
  const replaced = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const [photo] = await storageService.loadPhotos();
    return storageService.addScan(storageService.archiveKey(), photo, { dataUrl: photo.originalUrl, fileName: 'better.png' }, null);
  });
  expect(replaced.restoredFrame).toBeUndefined();
});

test('a restored document page keeps its proportions', async ({ page }) => {
  await page.goto('/');
  const { original, restored } = await draw(page, CROPPED);
  const image = await page.evaluate(async ({ original, restored }) => {
    localStorage.setItem('ancestry-lens-gemini-key', 'test-key');
    const real = window.fetch;
    window.fetch = (input, init) => String(input instanceof Request ? input.url : input).startsWith('https://generativelanguage.')
      ? Promise.resolve(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: restored } }] } }] }), { headers: { 'Content-Type': 'application/json' } })) : real(input, init);
    const { restorePhoto } = await import('/services/aiProvider.ts');
    return (await restorePhoto(original, { kind: 'document' }, 'gemini')).image;
  }, { original, restored });
  const size = await sizeOf(page, image);
  expect(size.width / size.height / (PICTURE.width / PICTURE.height)).toBeCloseTo(1, 2);
});
