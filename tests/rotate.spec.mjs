import { test, expect } from '@playwright/test';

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
  await page.reload();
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
