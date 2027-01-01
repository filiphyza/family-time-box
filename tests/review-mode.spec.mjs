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

test('every AI suggestion can be rejected: its value goes, and it does not come back', async ({ page }) => {
  await seed(page, [{ ...PHOTOS[3], unconfirmed: { date: true }, autoSuggestions: { faces: false, metadata: true } }, PHOTOS[0]]);
  await start(page).click();
  while (await description(page).inputValue() !== 'By the lake') await panel(page).getByRole('button', { name: 'Skip for now', exact: true }).click();
  await panel(page).getByRole('button', { name: 'Reject: Description, By the lake', exact: true }).click();
  await expect(description(page)).toHaveValue('');
  await panel(page).getByRole('button', { name: 'Reject: Date Taken, 1963', exact: true }).click();
  await panel(page).getByRole('button', { name: 'Reject: Location, Skalica', exact: true }).click();
  await panel(page).getByRole('button', { name: 'Not this person: Eva', exact: true }).click();
  await expect(panel(page)).toContainText('Everything on this photo is confirmed.');
  await expect.poll(async () => { const photo = await stored(page, 'suggested'); return [photo.aiMetadata, photo.faceTags, photo.people, photo.dateOfPhoto, photo.location, photo.description, photo.unconfirmed?.date, photo.autoSuggestions?.metadata, photo.rejectedFaces?.map(({ name }) => name)]; })
    .toEqual([{}, [], [], '', '', '', false, false, ['Eva']]);
  // What the family wrote itself is only confirmed here, or changed below.
  await panel(page).getByRole('button', { name: 'Next photo to review', exact: true }).click();
  await expect(description(page)).toHaveValue('marked');
  await expect(panel(page).getByRole('button', { name: /^(Reject|Not this person)/ })).toHaveCount(0);
});

test('on a phone all answers to a suggestion fit', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page, [{ ...PHOTOS[3], unconfirmed: { date: true } }]);
  await start(page).click();
  for (const name of ['Reject: Description, By the lake', 'Reject: Date Taken, 1963', 'Not this person: Eva']) {
    const answer = panel(page).getByRole('button', { name, exact: true });
    await answer.scrollIntoViewIfNeeded();
    await expect(answer).toBeInViewport({ ratio: 1 });
  }
  expect(await panel(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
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

const choose = page => page.getByRole('button', { name: 'Choose what to review', exact: true });
const types = page => page.getByRole('group', { name: 'Choose what to review', exact: true });
const type = (page, name) => types(page).getByRole('checkbox', { name, exact: true });
// One photo with both kinds: an AI place, and a date and a person the family is not sure about.
const MIXED = [...PHOTOS, { id: 'mixed', dateOfPhoto: '1965', location: 'Holíč', people: ['Anna'], unconfirmed: { date: true, people: [{ name: 'Anna' }] },
  aiMetadata: { location: { value: 'Holíč', sourcePhotoIds: [] } } }];

test('AI suggestions are reviewed apart from unconfirmed details', async ({ page }) => {
  await seed(page, MIXED);
  await expect(start(page)).toHaveText('Review(4)');
  await choose(page).click();
  // Each type says how many photos it has; the groups count a photo once.
  await expect(types(page).locator('label')).toHaveText(['AI suggestions2', 'Dates1', 'Places2', 'People1', 'Recognized faces without a tag0', 'Series0', 'Descriptions1', 'Unconfirmed details3', 'Dates3', 'Places1', 'People2']);
  await type(page, 'Unconfirmed details').uncheck();
  await expect(start(page)).toHaveText('Review: AI suggestions(2)');
  await page.keyboard.press('Escape');
  await expect(types(page)).toHaveCount(0);
  await expect(choose(page)).toBeFocused();

  await start(page).click();
  await expect(description(page)).toHaveValue('By the lake');
  await expect(panel(page)).toContainText('AI suggestions');
  await panel(page).getByRole('button', { name: 'Skip for now', exact: true }).click();
  await expect(description(page)).toHaveValue('mixed');
  await expect(confirms(page)).toHaveCount(1);
  await expect(panel(page)).toContainText('Also waiting on this photo, not in this review: 2');
  await panel(page).getByRole('button', { name: 'Confirm: Location, Holíč', exact: true }).click();
  await expect(panel(page)).toContainText('Everything chosen for review on this photo is confirmed.');
  await expect.poll(async () => (await stored(page, 'mixed')).aiMetadata).toEqual({});
  expect((await stored(page, 'mixed')).unconfirmed).toEqual({ date: true, people: [{ name: 'Anna' }] });
  await page.keyboard.press('Escape');
  await expect(start(page)).toHaveText('Review: AI suggestions(1)');

  // The choice is kept, and the other kind can be reviewed on its own.
  await page.reload();
  await expect(start(page)).toHaveText('Review: AI suggestions(1)');
  await choose(page).click();
  await type(page, 'Unconfirmed details').check();
  await type(page, 'AI suggestions').uncheck();
  await expect(start(page)).toHaveText('Review: Unconfirmed details(3)');
});

test('single types can be reviewed, and choosing none leaves nothing to review', async ({ page }) => {
  await seed(page, MIXED);
  await choose(page).click();
  await type(page, 'AI suggestions').uncheck();
  const unconfirmed = types(page).getByRole('group', { name: 'Unconfirmed details', exact: true });
  await unconfirmed.getByRole('checkbox', { name: 'Dates', exact: true }).uncheck();
  await expect(type(page, 'Unconfirmed details')).toBeChecked({ indeterminate: true });
  await unconfirmed.getByRole('checkbox', { name: 'People', exact: true }).uncheck();
  await expect(start(page)).toHaveText('Review: Unconfirmed details – Places(1)');
  await unconfirmed.getByRole('checkbox', { name: 'Places', exact: true }).uncheck();
  await expect(start(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(start(page)).toHaveAttribute('title', 'Choose at least one type to review.');
});

test('on a phone the review types fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await seed(page, MIXED);
  await choose(page).click();
  await type(page, 'Unconfirmed details').uncheck();
  const box = await types(page).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the page is called Photos, in Slovak Fotoalbum', async ({ page }) => {
  await seed(page, PHOTOS);
  await expect(page.getByRole('heading', { level: 1, name: 'Photos', exact: true })).toBeVisible();
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ language: 'sk', storageType: 'local' }); });
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Fotoalbum', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Kontrola/ })).toHaveText('Kontrola(3)');
});
