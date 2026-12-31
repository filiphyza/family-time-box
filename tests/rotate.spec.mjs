import { test, expect } from '@playwright/test';
import { ascii, jpeg, loadSource, long, png, rational, short, tiff, webp, xmp, xmpList } from './metadata-files.mjs';

const { readFileMetadata } = await loadSource('utils/fileMetadata.ts');
const { readExif, entryNumber } = await loadSource('utils/exif.ts');

// A 300×200 scan with a red corner mark, and a restored version that shows its right two thirds.
const TAG = { id: 'anna-face', name: 'Anna', personId: 'anna', x: 90, y: 20 };
const FRAME = { x: 40, y: 0, width: 60, height: 100 };

const seed = (page, photo = {}) => page.evaluate(async ({ TAG, FRAME, photo }) => {
  const draw = (width, x) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height: 200 }), context = canvas.getContext('2d');
    context.fillStyle = '#8899aa'; context.fillRect(0, 0, width, 200);
    context.fillStyle = '#ff0000'; context.fillRect(x - 10, 30, 20, 20); // the face, at 90 % / 20 % of the scan
    return canvas.toDataURL();
  };
  const { storageService } = await import('/services/storageService.ts');
  await storageService.savePhoto({ id: 'scan', fileName: 'scan.png', uploadDate: 1, description: 'Anna at home', location: 'Nitra', dateOfPhoto: '1967', notes: 'kept',
    people: ['Anna'], personIds: ['anna'], tags: [], isRestoring: false, originalUrl: draw(300, 270), restoredUrl: draw(180, 150), restoredFrame: FRAME,
    faceTags: [TAG], rejectedFaces: [{ x: 10, y: 30, name: 'Eva' }], ...photo });
}, { TAG, FRAME, photo });
const stored = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos())[0];
});
/** The size of a picture and where its red mark is, in percent. */
const look = (page, source) => page.evaluate(async source => {
  const bitmap = await createImageBitmap(await (await fetch(source)).blob());
  const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height }), context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let count = 0, x = 0, y = 0;
  for (let at = 0; at < data.length; at += 4) if (data[at] > 200 && data[at + 1] < 80) { count++; x += at / 4 % canvas.width + 0.5; y += Math.floor(at / 4 / canvas.width) + 0.5; }
  return { width: canvas.width, height: canvas.height, x: Math.round(x / count / canvas.width * 100), y: Math.round(y / count / canvas.height * 100) };
}, source);
const openPhoto = async page => {
  await page.goto('/'); // not a reload: with an open photo in the address the app opens it again, over the gallery
  await page.getByRole('img', { name: 'Anna at home', exact: true }).click();
  return page.getByRole('dialog', { name: 'Photo Details', exact: true });
};
const rotate = async (scope, name) => {
  await scope.getByRole('group', { name: 'Rotate', exact: true }).getByRole('button', { name, exact: true }).click();
  await expect(scope.getByRole('status').filter({ hasText: 'Rotating' })).toHaveCount(0);
};
const noAi = page => page.route(/generativelanguage|fal\.(run|ai)|anthropic/, () => { throw new Error('Rotating must not ask an AI.'); });

for (const [name, turns, size, face, frame, no] of [
  ['90° right', 1, [200, 300], [80, 90], { x: 0, y: 40, width: 100, height: 60 }, [70, 10]],
  ['90° left', 3, [200, 300], [20, 10], { x: 0, y: 0, width: 100, height: 60 }, [30, 90]],
  ['180°', 2, [300, 200], [10, 80], { x: 0, y: 0, width: 60, height: 100 }, [90, 70]],
]) test(`a photo turned ${name} keeps its tags on the faces, in both versions`, async ({ page }, testInfo) => {
  await page.goto('/');
  await noAi(page);
  await seed(page);
  const editor = await openPhoto(page);
  const before = await stored(page);
  await rotate(editor, name);
  await expect.poll(async () => (await stored(page)).originalRevision).not.toBe(before.originalRevision);
  const photo = await stored(page);
  expect(await look(page, photo.originalUrl)).toEqual({ width: size[0], height: size[1], x: face[0], y: face[1] });
  const tag = photo.faceTags[0];
  expect([tag.x, tag.y, tag.name, tag.id]).toEqual([...face, 'Anna', 'anna-face']);
  expect(photo.restoredFrame).toEqual(frame);
  expect(photo.rejectedFaces).toEqual([{ x: no[0], y: no[1], name: 'Eva' }]);
  expect(photo).toMatchObject({ description: 'Anna at home', location: 'Nitra', dateOfPhoto: '1967', notes: 'kept', people: ['Anna'] });
  // The tag is on the face of the restored picture that is shown.
  const shown = await look(page, photo.restoredUrl);
  expect([shown.width, shown.height]).toEqual(turns % 2 ? [200, 180] : [180, 200]);
  const dot = await editor.getByRole('button', { name: /^Show name: Anna/ }).boundingBox();
  const image = await editor.getByRole('img', { name: 'Main view' }).boundingBox();
  expect(Math.abs((dot.x + dot.width / 2 - image.x) / image.width * 100 - shown.x)).toBeLessThan(2);
  expect(Math.abs((dot.y + dot.height / 2 - image.y) / image.height * 100 - shown.y)).toBeLessThan(2);
  // The gallery's preview too.
  const preview = await look(page, photo.thumbnailUrl);
  expect(preview.width / preview.height).toBeCloseTo(shown.width / shown.height, 1);
  await editor.getByRole('group', { name: 'Rotate' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('rotated.png') });
});

test('four turns bring everything back, and a failed one changes nothing', async ({ page }) => {
  await page.goto('/');
  await seed(page);
  const editor = await openPhoto(page);
  const before = await stored(page);
  for (let turn = 0; turn < 4; turn++) {
    const { originalRevision } = await stored(page);
    await rotate(editor, '90° right');
    await expect.poll(async () => (await stored(page)).originalRevision).not.toBe(originalRevision);
  }
  const photo = await stored(page);
  expect(photo.originalUrl).toBe(before.originalUrl); // a PNG is turned without loss
  expect(photo.faceTags).toEqual(before.faceTags);
  expect(photo.restoredFrame).toEqual(before.restoredFrame);
  // Another tab turned it meanwhile.
  await page.evaluate(async () => {
    const { BrowserPhotoStorage } = await import('/services/browserPhotoStorage.ts');
    const other = new BrowserPhotoStorage(), [photo] = await other.loadPhotos();
    await other.savePhoto({ ...photo, originalRevision: 'elsewhere', notes: 'from elsewhere' });
  });
  await rotate(editor, '180°');
  await expect(editor.getByRole('alert').filter({ hasText: 'could not be rotated' })).toBeVisible();
  expect(await stored(page)).toMatchObject({ originalRevision: 'elsewhere', notes: 'from elsewhere', originalUrl: before.originalUrl });
});

test('a photo that another device joins meanwhile is not turned, and is loaded again', async ({ page }) => {
  await page.goto('/');
  await seed(page);
  const editor = await openPhoto(page), before = await stored(page);
  await page.evaluate(async () => {
    const { storageService: { adapter } } = await import('/services/storageService.ts'), { savePhoto, saveResult } = adapter;
    const joined = async () => {
      Object.assign(adapter, { savePhoto, saveResult });
      await saveResult.call(adapter, 'scan', {}, photo => ({ ...photo, mergedIds: ['x'], otherScans: [{ id: 'x-1', originalUrl: photo.originalUrl, fileName: 'other.png', width: 300, height: 200 }] }));
    };
    adapter.savePhoto = async (...args) => { await joined(); return savePhoto.apply(adapter, args); };
    adapter.saveResult = async (...args) => { if (args[3]) await joined(); return saveResult.apply(adapter, args); };
  });
  await rotate(editor, '90° right');
  await expect(editor.getByRole('alert').filter({ hasText: 'could not be rotated' })).toContainText('latest version');
  expect(await stored(page)).toMatchObject({ originalUrl: before.originalUrl, originalRevision: before.originalRevision, faceTags: before.faceTags, mergedIds: ['x'] });
  await expect(editor.getByRole('region', { name: 'Scans', exact: true })).toContainText('other.png');
  await rotate(editor, '90° right');
  await expect(editor.getByRole('alert').filter({ hasText: 'could not be rotated' })).toHaveCount(0);
  expect(await stored(page)).toMatchObject({ mergedIds: ['x'], otherScans: [{ id: 'x-1' }], faceTags: [{ x: 80, y: 90 }] });
});

test('a portrait that could not be turned along is told', async ({ page }) => {
  await page.goto('/');
  await seed(page);
  await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.saveFamilyTree({ rootId: 'anna', families: [], people: [{ id: 'anna', name: 'Anna', avatarPhotoId: 'scan', avatarCrop: { x: 80, y: 25, zoom: 3 } }] }));
  const editor = await openPhoto(page), before = await stored(page);
  await page.evaluate(async () => { (await import('/services/storageService.ts')).storageService.editFamilyTree = async () => { throw new Error('Test failure'); }; });
  await rotate(editor, '90° right');
  await expect(editor.getByRole('alert').filter({ hasText: 'portrait' })).toContainText('family tree');
  expect((await stored(page)).originalRevision).not.toBe(before.originalRevision);
});

test('a portrait in the family tree keeps showing the same place', async ({ page }) => {
  await page.goto('/');
  await seed(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.saveFamilyTree({ rootId: 'anna', families: [], people: [
      { id: 'anna', name: 'Anna', avatarPhotoId: 'scan', avatarCrop: { x: 80, y: 25, zoom: 3 } }] });
  });
  const editor = await openPhoto(page);
  await rotate(editor, '90° right');
  await expect.poll(() => page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    return (await storageService.loadFamilyTree()).people[0].avatarCrop;
  })).toEqual({ x: 75, y: 80, zoom: 3 });
});

test('a document page turns with its restored version', async ({ page }) => {
  await page.goto('/');
  await noAi(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const draw = (width, height, color) => { const canvas = Object.assign(document.createElement('canvas'), { width, height }), context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, width, height); return canvas.toDataURL(); };
    const pages = [await storageService.storeDocumentPage('letter', draw(300, 200, '#cba'), 'one.png'), await storageService.storeDocumentPage('letter', draw(300, 200, '#abc'), 'two.png')];
    await storageService.saveDocument({ id: 'letter', name: 'A letter', pages, uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '' });
    await storageService.saveDocumentResult(storageService.archiveKey(), 'letter', draw(240, 160, '#fed'), () => {}, (document, images) => ({ ...document, pages: document.pages.map((item, index) => index ? item : { ...item, ...images }) }));
  });
  await page.reload();
  await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
  await page.getByText('A letter', { exact: true }).first().click();
  const editor = page.getByRole('dialog').first();
  const edit = editor.getByRole('button', { name: /^Edit/ });
  if (await edit.count()) await edit.first().click();
  await rotate(page.getByRole('dialog').first(), '90° right');
  await expect.poll(() => page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const size = async url => { const bitmap = await createImageBitmap(await (await fetch(url)).blob()); return [bitmap.width, bitmap.height]; };
    const [{ pages }] = await storageService.loadDocuments();
    return [await size(pages[0].originalUrl), await size(pages[0].restoredUrl), pages[0].aspect, await size(pages[1].originalUrl), pages[1].restoredUrl];
  })).toEqual([[200, 300], [160, 240], 0.667, [300, 200], undefined]);
});

// ---- What the file says about itself

const CAMERA = { main: { 0x010f: ascii('Vymyslená'), 0x0110: ascii('Model 1'), 0x0112: short(6), 0x011a: rational([300, 1]), 0x011b: rational([200, 1]), 0x0128: short(2) },
  exif: { 0x9003: ascii('1989:03:05 14:30:10'), 0xa001: short(0xffff), 0xa002: long(300), 0xa003: long(200) },
  gps: { 1: ascii('N'), 2: rational([48, 1], [30, 1], [0, 1]), 3: ascii('E'), 4: rational([17, 1], [15, 1], [0, 1]) } };
/** The metadata parts of an invented file, to put into a picture that the browser draws: [where, bytes]. */
const partsOf = { 'image/jpeg': given => { const file = jpeg(given); return [2, file.subarray(2, file.indexOf(Buffer.from([0xff, 0xc0])))]; }, 'image/png': given => { const file = png({ xmp: given.xmp, perMetre: given.perMetre }), exif = png({ exif: given.exif }); return [33, Buffer.concat([file.subarray(33, file.indexOf('IDAT') - 4), exif.subarray(exif.indexOf('eXIf') - 4, -12)])]; } };
/** A 300×200 picture with the red mark at 90 % / 20 % as it is stored, with these metadata, as a data URL. */
const drawn = (page, type, given) => page.evaluate(async ({ type, at, parts }) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 300, height: 200 }), context = canvas.getContext('2d');
  context.fillStyle = '#8899aa'; context.fillRect(0, 0, 300, 200); context.fillStyle = '#ff0000'; context.fillRect(260, 30, 20, 20);
  const plain = new Uint8Array(await (await new Promise(done => canvas.toBlob(done, type, 0.95))).arrayBuffer());
  const reader = new FileReader(); reader.readAsDataURL(new Blob([plain.subarray(0, at), new Uint8Array(parts), plain.subarray(at)], { type }));
  await new Promise(done => { reader.onload = done; });
  return reader.result;
}, { type, at: partsOf[type](given)[0], parts: [...partsOf[type](given)[1]] });
const bytesOf = async (page, url) => Buffer.from(await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], url));
const turnedByApp = (page, url, turns) => page.evaluate(async ({ url, turns }) => (await import('/services/storageService.ts')).rotatePicture(url, turns), { url, turns });

test('a camera photo that is turned shows upright and keeps camera, time and place, in both versions', async ({ page }) => {
  await page.goto('/');
  await noAi(page);
  const originalUrl = await drawn(page, 'image/jpeg', { exif: tiff(CAMERA), xmp: xmp(xmpList('dc:title', 'Alt', 'Žatva')) }), restoredUrl = await drawn(page, 'image/png', { xmp: xmp(xmpList('dc:title', 'Alt', 'Vylepšená')) });
  expect(await look(page, originalUrl)).toEqual({ width: 200, height: 300, x: 80, y: 90 }); // the browser turns it by its orientation
  await seed(page, { originalUrl, restoredUrl, restoredFrame: undefined });
  const editor = await openPhoto(page), before = await stored(page);
  await rotate(editor, '90° right');
  await expect.poll(async () => (await stored(page)).originalRevision).not.toBe(before.originalRevision);
  const photo = await stored(page), file = await bytesOf(page, photo.originalUrl);
  expect(await look(page, photo.originalUrl)).toEqual({ width: 300, height: 200, x: 10, y: 80 });
  expect(readFileMetadata(file)).toEqual({ title: 'Žatva', keywords: [], camera: { make: 'Vymyslená', model: 'Model 1' }, taken: '1989-03-05T14:30:10', gps: { latitude: 48.5, longitude: 17.25 }, pixels: { width: 300, height: 200 }, dpi: { x: 300, y: 200 } });
  const block = readExif(file.subarray(file.indexOf('II*\0')));
  expect([entryNumber(block, block.main.get(0x0112)), ...[0xa001, 0xa002, 0xa003].map(tag => entryNumber(block, block.exif.get(tag)))]).toEqual([1, 1, 300, 200]);
  expect(readFileMetadata(await bytesOf(page, photo.restoredUrl))).toEqual({ title: 'Vylepšená', keywords: [], pixels: { width: 200, height: 300 } });
});

test('the size, the resolution and the red mark are right for every turn', async ({ page }) => {
  await page.goto('/');
  for (const [type, given] of [['image/jpeg', { exif: tiff({ main: { ...CAMERA.main, 0x0112: short(1) } }) }], ['image/png', { perMetre: 5000, exif: tiff({ main: { ...CAMERA.main, 0x0112: short(1) } }) }]]) {
    const url = await drawn(page, type, given);
    for (const [turns, size, mark, dpi] of [[1, [200, 300], [80, 90], [200, 300]], [2, [300, 200], [10, 80], [300, 200]], [3, [200, 300], [20, 10], [200, 300]]]) {
      const turned = await turnedByApp(page, url, turns), read = readFileMetadata(await bytesOf(page, turned));
      expect(turned.startsWith(`data:${type}`)).toBe(true);
      expect(await look(page, turned)).toEqual({ width: size[0], height: size[1], x: mark[0], y: mark[1] });
      expect(read).toMatchObject({ camera: { make: 'Vymyslená' }, pixels: { width: size[0], height: size[1] }, dpi: { x: dpi[0], y: dpi[1] } });
    }
  }
});

test('damaged metadata do not stop a turn, and none are invented', async ({ page }) => {
  await page.goto('/');
  const exif = tiff(CAMERA), broken = Buffer.from(exif); broken.fill(0xff, 8);
  for (const type of ['image/jpeg', 'image/png']) {
    const plain = await turnedByApp(page, await drawn(page, type, {}), 1), pixels = readFileMetadata(await bytesOf(page, plain));
    expect(pixels).toEqual({ keywords: [], pixels: { width: 200, height: 300 } });
    for (const given of [{ exif: broken }, { exif: exif.subarray(0, 20) }, { exif: Buffer.from('nonsense') }, { xmp: Buffer.from('<x:xmpmeta><rdf:RDF>') }]) expect(await turnedByApp(page, await drawn(page, type, given), 1)).toBe(plain);
  }
  // Even when the writer itself fails.
  const url = await drawn(page, 'image/jpeg', { exif: tiff({ main: { 0x010f: ascii('A') } }) });
  await page.evaluate(() => { TextEncoder.prototype.encode = DataView.prototype.setUint16 = () => { throw new Error('Test failure'); }; });
  expect(await look(page, await turnedByApp(page, url, 1))).toEqual({ width: 200, height: 300, x: 80, y: 90 });
});

test('when the code that keeps the metadata cannot be loaded, nothing is turned', async ({ page }) => {
  await page.goto('/');
  await seed(page, { originalUrl: await drawn(page, 'image/jpeg', { exif: tiff(CAMERA) }), restoredUrl: undefined, restoredFrame: undefined });
  const editor = await openPhoto(page), before = await stored(page);
  await page.route('**/utils/writeMetadata.ts*', route => route.abort());
  await rotate(editor, '90° right');
  await expect(editor.getByRole('alert').filter({ hasText: 'could not be rotated' })).toBeVisible();
  expect(await stored(page)).toEqual(before);
  await page.unroute('**/utils/writeMetadata.ts*');
  await rotate(await openPhoto(page), '90° right');
  await expect.poll(async () => (await stored(page)).originalRevision).not.toBe(before.originalRevision);
  expect(readFileMetadata(await bytesOf(page, (await stored(page)).originalUrl)).camera).toEqual({ make: 'Vymyslená', model: 'Model 1' });
});

test('a WebP becomes a JPEG with its details', async ({ page }) => {
  await page.goto('/');
  const url = await page.evaluate(() => { const canvas = Object.assign(document.createElement('canvas'), { width: 300, height: 200 }); canvas.getContext('2d').fillRect(0, 0, 300, 200); return canvas.toDataURL('image/webp', 0.9); });
  const drawing = Buffer.from(url.split(',')[1], 'base64'), start = drawing.indexOf('VP8 '), picture = drawing.subarray(start, start + 8 + drawing.readUInt32LE(start + 4) + drawing.readUInt32LE(start + 4) % 2), model = webp({ exif: tiff(CAMERA), width: 300, height: 200 }), extended = model.subarray(12, 30), exif = model.subarray(model.indexOf('EXIF'));
  extended[8] = 0x08;
  const size = Buffer.alloc(4); size.writeUInt32LE(4 + extended.length + picture.length + exif.length);
  const file = Buffer.concat([Buffer.from('RIFF'), size, Buffer.from('WEBP'), extended, picture, exif]);
  const turned = await turnedByApp(page, `data:image/webp;base64,${file.toString('base64')}`, 1), bytes = await bytesOf(page, turned);
  expect(turned.startsWith('data:image/jpeg')).toBe(true);
  expect(readFileMetadata(bytes)).toMatchObject({ camera: { make: 'Vymyslená', model: 'Model 1' }, taken: '1989-03-05T14:30:10', pixels: { width: 200, height: 300 }, dpi: { x: 200, y: 300 } });
  expect([...bytes.subarray(13, 18)]).toEqual([1, 0, 200, 1, 44]); // the JPEG's own resolution says the same
});
