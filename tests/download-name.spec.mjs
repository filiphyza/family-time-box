import { test, expect } from '@playwright/test';

/** Images of the cloud archive come from another origin, where browsers ignore the link's own file name. */
const STORAGE = 'https://firebasestorage.googleapis.com/v0/b/x/o';

async function seed(page, { blocked = false } = {}) {
  await page.goto('/');
  const [jpeg, png] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 300; canvas.height = 200;
    canvas.getContext('2d').fillRect(0, 0, 300, 200);
    return ['image/jpeg', 'image/png'].map(type => canvas.toDataURL(type).split(',')[1]);
  });
  await page.context().route(`${STORAGE}/**`, route => {
    const name = new URL(route.request().url()).pathname.split('%2F').pop();
    if (blocked && route.request().resourceType() === 'fetch') return route.abort();
    return route.fulfill({
      // The stored type is not to be trusted: the bytes are.
      body: Buffer.from(name === 'original' ? jpeg : png, 'base64'), contentType: name === 'original' ? 'application/octet-stream' : 'image/png',
      headers: { 'access-control-allow-origin': '*', 'content-disposition': `inline; filename*=utf-8''${name}` },
    });
  });
  await page.evaluate(async storage => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    await storageService.savePhoto({
      id: 'cloud-1', fileName: 'scan.jpg', originalUrl: `${storage}/photos%2Fcloud-1%2Foriginal?alt=media`, restoredUrl: `${storage}/photos%2Fcloud-1%2Frestored?alt=media`,
      uploadDate: 1, dateOfPhoto: '1960', description: 'Memory', location: '', tags: [], isRestoring: false, people: [], faceTags: [],
    });
  }, STORAGE);
  await page.reload();
  await page.getByRole('img', { name: 'Memory', exact: true }).click();
  return { jpeg, png };
}

const download = async page => {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog', { name: 'Photo Details', exact: true }).getByRole('link', { name: 'Download', exact: true }).click()]);
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return { name: file.suggestedFilename(), data: Buffer.concat(chunks).toString('base64') };
};

test('a photo from cloud storage downloads with the extension of its real format', async ({ page }) => {
  const { jpeg, png } = await seed(page);
  expect(await download(page)).toEqual({ name: 'family-time-box-cloud-1.png', data: png });
  await page.getByRole('button', { name: /Toggle Original|original/i }).first().click();
  expect(await download(page)).toEqual({ name: 'family-time-box-cloud-1.jpg', data: jpeg });
  await expect(page.getByRole('dialog', { name: 'Photo Details', exact: true })).toBeVisible();
});

test('when the image cannot be read, it opens beside the app', async ({ page }) => {
  await seed(page, { blocked: true });
  const [opened] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'Download', exact: true }).click()]);
  expect(opened.url()).toContain('restored');
  await expect(page.getByRole('dialog', { name: 'Photo Details', exact: true })).toBeVisible();
});
