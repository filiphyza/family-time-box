import { test, expect } from '@playwright/test';

// A suggestion can be unsure. Accepting it keeps the doubt, unless the family says that it is certain.
const suggestedBy = 'Claude';
const unsure = id => ({ id, dateOfPhoto: '1975', location: 'Senica', people: ['Eva'],
  aiMetadata: { dateOfPhoto: { value: '1975', sourcePhotoIds: [], suggestedBy }, location: { value: 'Senica', sourcePhotoIds: [], suggestedBy } },
  faceTags: [{ id: 'f', name: 'Eva', x: 30, y: 30, aiSuggested: true, aiAddedPerson: true, suggestedBy }],
  unconfirmed: { date: true, location: true, people: [{ name: 'Eva' }] } });
const seed = async (page, photos, language = 'en') => {
  await page.goto('/');
  await page.evaluate(async ([photos, language]) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 300;
    canvas.getContext('2d').fillRect(0, 0, 400, 300);
    for (const photo of photos) await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1,
      description: photo.id, dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, ...photo });
  }, [photos, language]);
  await page.reload();
};
const stored = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos()).find(photo => photo.id === id);
}, id);
const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const start = page => page.getByRole('button', { name: /^Review/ }).first();
const panel = page => page.getByRole('region', { name: 'Review', exact: true });
const openEditor = page => page.getByRole('link', { name: /one/ }).first().click();

test('in the editor each can be confirmed as unsure or as certain', async ({ page }) => {
  await seed(page, [unsure('one')]);
  await openEditor(page);
  await expect(button(editor(page), 'Confirm date')).toHaveCount(0);
  await button(editor(page), 'Confirm as unsure: Date Taken').click();
  await button(editor(page), 'It’s certain: Location').click();
  await button(editor(page), 'Confirm as unsure: Eva').click();
  await expect.poll(async () => (await stored(page, 'one')).faceTags).toEqual([{ id: 'f', name: 'Eva', x: 30, y: 30 }]);
  expect(await stored(page, 'one')).toMatchObject({ dateOfPhoto: '1975', location: 'Senica', people: ['Eva'], aiMetadata: {}, unconfirmed: { date: true, location: false, people: [{ name: 'Eva' }] } });
  await expect(editor(page).getByRole('checkbox', { name: 'Unconfirmed: Date Taken', exact: true })).toBeChecked();
  await expect(editor(page).getByRole('checkbox', { name: 'Unconfirmed: Location', exact: true })).not.toBeChecked();
});

test('a person can be confirmed as certain, and what is typed over a suggestion is not in doubt', async ({ page }) => {
  await seed(page, [unsure('one')]);
  await openEditor(page);
  await button(editor(page), 'It’s certain: Eva').click();
  const place = editor(page).getByRole('combobox', { name: 'Location', exact: true });
  await place.fill('Skalica');
  await place.blur(); // typed text is saved when the field is left
  await expect.poll(async () => (await stored(page, 'one')).unconfirmed).toEqual({ date: true, location: false, people: [] });
  expect(await stored(page, 'one')).toMatchObject({ location: 'Skalica', faceTags: [{ id: 'f', name: 'Eva', x: 30, y: 30 }] });
});

test('a letter typed by mistake and deleted again changes nothing', async ({ page }) => {
  await seed(page, [unsure('one')]);
  await openEditor(page);
  const place = editor(page).getByRole('combobox', { name: 'Location', exact: true });
  await place.press('End');
  await place.pressSequentially('x');
  await expect(button(editor(page), 'It’s certain: Location')).toHaveCount(0);
  await place.press('Backspace');
  await expect(button(editor(page), 'It’s certain: Location')).toBeVisible();
  await place.blur();
  await button(editor(page), 'It’s certain: Date Taken').click(); // saved after the typing
  await expect.poll(async () => (await stored(page, 'one')).unconfirmed.date).toBe(false);
  expect(await stored(page, 'one')).toMatchObject({ location: 'Senica', aiMetadata: { location: { value: 'Senica' } }, unconfirmed: { location: true } });
});

test('a suggestion without doubt has one button', async ({ page }) => {
  await seed(page, [{ ...unsure('one'), unconfirmed: undefined }]);
  await start(page).click();
  await expect(panel(page).getByRole('button', { name: /^Confirm: / })).toHaveCount(3);
  await expect(panel(page).getByRole('button', { name: /unsure|certain/ })).toHaveCount(0);
});

test('what the review confirms as unsure comes back in the next review, not in this one', async ({ page }) => {
  await seed(page, [unsure('one'), { id: 'two', dateOfPhoto: '1960', unconfirmed: { date: true } }]);
  await start(page).click();
  const description = editor(page).getByRole('textbox', { name: 'Description', exact: true });
  if (await description.inputValue() !== 'one') await button(panel(page), 'Skip for now').click();
  await expect(description).toHaveValue('one');
  await expect(panel(page).getByRole('note', { name: 'Unconfirmed' })).toHaveCount(3);
  await button(panel(page), 'Confirm as unsure: Date Taken, 1975').click();
  await button(panel(page), 'Confirm as unsure: People, Eva').click();
  await button(panel(page), 'It’s certain: Location, Senica').click();
  await expect(panel(page)).toContainText('Everything on this photo is confirmed.');
  await expect.poll(async () => (await stored(page, 'one')).unconfirmed).toEqual({ date: true, location: false, people: [{ name: 'Eva' }] });
  // A mark from before the review still has its turn, and is the last one.
  await button(panel(page), 'Next photo to review').click();
  await expect(description).toHaveValue('two');
  await expect(panel(page).getByRole('status')).toHaveText('Photos left: 1');
  await page.keyboard.press('Escape');
  await expect(start(page)).toHaveText('Review(2)');
  await start(page).click();
  if (await description.inputValue() !== 'one') await button(panel(page), 'Skip for now').click();
  await expect(button(panel(page), 'Confirm: Date Taken, 1975')).toBeVisible();
});

test('on a phone the two buttons fit, also in Slovak', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await seed(page, [unsure('one')], 'sk');
  await page.getByRole('button', { name: /^Kontrola/ }).first().click();
  const keep = page.getByRole('button', { name: /^Potvrdiť ako neisté: .*1975/ }).first(), sure = page.getByRole('button', { name: /^Je to určite tak: .*1975/ }).first();
  for (const item of [keep, sure]) {
    await item.scrollIntoViewIfNeeded();
    const box = await item.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    expect(box.height).toBeLessThan(50); // on one line
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
