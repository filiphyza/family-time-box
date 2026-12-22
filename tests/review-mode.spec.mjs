import { test, expect } from '@playwright/test';

const seed = async (page, photos) => {
  await page.goto('/');
  await page.evaluate(async photos => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 300;
    canvas.getContext('2d').fillRect(0, 0, 400, 300);
    for (const photo of photos) await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1,
      description: photo.id, dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, ...photo });
  }, photos);
  await page.reload();
};
const stored = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos()).find(photo => photo.id === id);
}, id);
const PHOTOS = [
  { id: 'marked', dateOfPhoto: '1961', location: 'Senica', people: ['Anna'], unconfirmed: { date: true, location: true, people: [{ name: 'Anna' }] } },
  { id: 'settled', dateOfPhoto: '1962', location: 'Gbely', people: ['Anna'] },
  { id: 'stale', dateOfPhoto: '', people: [], unconfirmed: { date: true, location: false, people: [{ name: 'Anna' }] } },
  { id: 'suggested', dateOfPhoto: '1963', location: 'Skalica', description: 'By the lake', people: ['Eva'],
    aiMetadata: { dateOfPhoto: { value: '1963', sourcePhotoIds: [] }, location: { value: 'Skalica', sourcePhotoIds: [] }, description: { value: 'By the lake', sourcePhotoIds: [] } },
    faceTags: [{ id: 'f', name: 'Eva', x: 30, y: 30, aiSuggested: true, aiAddedPerson: true }] },
  { id: 'third', dateOfPhoto: '1964', location: 'Senica', unconfirmed: { date: true } },
];
const start = page => page.getByRole('button', { name: /^Review/ });
const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const panel = page => editor(page).getByRole('region', { name: 'Review', exact: true });
const confirms = page => panel(page).getByRole('button', { name: /^Confirm:/ });
const description = page => editor(page).getByRole('textbox', { name: 'Description', exact: true });

test('review loops through only the photos with something to confirm', async ({ page }) => {
  await seed(page, PHOTOS);
  await expect(start(page)).toHaveText('Review(3)');
  await start(page).click();
  await expect(description(page)).toHaveValue('marked');
  await expect(panel(page)).toContainText('Photos left: 3');
  for (const next of ['By the lake', 'third', 'marked']) {
    await panel(page).getByRole('button', { name: 'Skip for now', exact: true }).click();
    await expect(description(page)).toHaveValue(next);
  }
  await page.keyboard.press('ArrowLeft'); // backwards past the first photo
  await expect(description(page)).toHaveValue('third');
  await page.keyboard.press('ArrowRight');
  await expect(description(page)).toHaveValue('marked');
  await page.keyboard.press('Escape');
  // Opening a photo normally is not a review, and does not loop.
  await page.getByRole('img', { name: 'marked', exact: true }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByLabel('Photo position')).toHaveText('1 / 5');
  await page.keyboard.press('ArrowLeft');
  await expect(description(page)).toHaveValue('marked');
});

test('confirming family marks and AI suggestions saves them and empties the queue', async ({ page }) => {
  await seed(page, PHOTOS);
  await start(page).click();
  await expect(confirms(page)).toHaveCount(3);
  await panel(page).getByRole('button', { name: 'Confirm: People, Anna', exact: true }).click();
  await panel(page).getByRole('button', { name: 'Confirm: Date Taken, 1961', exact: true }).click();
  await panel(page).getByRole('button', { name: 'Confirm: Location, Senica', exact: true }).click();
  await expect(panel(page)).toContainText('Everything on this photo is confirmed.');
  await expect.poll(async () => (await stored(page, 'marked')).unconfirmed).toEqual({ date: false, location: false, people: [] });

  await panel(page).getByRole('button', { name: 'Next photo to review', exact: true }).click();
  await expect(description(page)).toHaveValue('By the lake');
  await expect(confirms(page)).toHaveCount(4);
  while (await confirms(page).count()) await confirms(page).first().click();
  await expect.poll(async () => { const photo = await stored(page, 'suggested'); return [photo.aiMetadata, photo.faceTags[0].aiSuggested ?? null, photo.people, photo.dateOfPhoto, photo.location, photo.description]; })
    .toEqual([{}, null, ['Eva'], '1963', 'Skalica', 'By the lake']);

  await panel(page).getByRole('button', { name: 'Next photo to review', exact: true }).click();
  await expect(description(page)).toHaveValue('third');
  await confirms(page).click();
  await expect(panel(page)).toContainText('All done.');
  await panel(page).getByRole('button', { name: 'Finish review', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(start(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(start(page)).toHaveAttribute('title', 'No photos are waiting for review.');
  await start(page).click({ force: true });
  await expect(editor(page)).toHaveCount(0);
});

test('review follows the filters and opens the editor even when edit mode is off', async ({ page }) => {
  await seed(page, PHOTOS);
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).click();
  await page.getByPlaceholder('Search memories, people, places...').fill('Senica');
  await expect(start(page)).toHaveText('Review(2)');
  await start(page).click();
  await expect(panel(page)).toContainText('Photos left: 2');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('switch', { name: 'Edit mode', exact: true })).toHaveAttribute('aria-checked', 'false');
});

test('the page is called Photos, in Slovak Fotoalbum', async ({ page }) => {
  await seed(page, PHOTOS);
  await expect(page.getByRole('heading', { level: 1, name: 'Photos', exact: true })).toBeVisible();
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ language: 'sk', storageType: 'local' }); });
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Fotoalbum', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Kontrola/ })).toHaveText('Kontrola(3)');
});
