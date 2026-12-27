import { test, expect } from '@playwright/test';
import { archive, letter, openCloudApp, photo } from './cloud-app.mjs';

// What is typed is saved, and so recorded in the change history, once: when the field is left.
const data = () => archive({ photos: { one: photo('one', { description: 'Garden' }), two: photo('two', { description: 'Lake' }) }, documents: { d: letter('d') } });
const savesOf = (server, path, field) => server.written.filter(item => item.path.endsWith(path) && item.fields && field in item.fields);
const openPhoto = async page => {
  const { server } = await openCloudApp(page, { data: data() });
  await page.getByRole('button', { name: /Garden/ }).first().click();
  const place = page.getByRole('combobox', { name: 'Location', exact: true });
  await place.waitFor();
  server.written.length = 0;
  return { server, place, saves: field => savesOf(server, 'photos/one', field) };
};
const quiet = page => page.waitForTimeout(700); // long enough for a save that must not come

test('a place typed in a photo is saved once, when the field is left', async ({ page }) => {
  const { place, saves } = await openPhoto(page);
  await place.pressSequentially('Hrad Branč', { delay: 30 });
  await expect(place).toHaveValue('Hrad Branč');
  await quiet(page);
  expect(saves('location')).toHaveLength(0);
  await place.press('Tab');
  await expect.poll(() => saves('location').length).toBe(1);
  await quiet(page);
  expect(saves('location')).toHaveLength(1);
  expect(JSON.stringify(saves('location')[0].fields.location)).toContain('Hrad Branč');
});

test('the parts of a date are saved together', async ({ page }) => {
  const { saves } = await openPhoto(page);
  await page.getByLabel(/precision/i).selectOption('date');
  await page.getByLabel(/date taken year/i).pressSequentially('1950');
  await page.getByLabel(/date taken month/i).selectOption('5');
  await page.getByLabel(/date taken day/i).pressSequentially('26');
  await quiet(page);
  expect(saves('dateOfPhoto')).toHaveLength(0);
  await page.getByRole('textbox', { name: 'Description', exact: true }).focus();
  await expect.poll(() => saves('dateOfPhoto').length).toBe(1);
  expect(JSON.stringify(saves('dateOfPhoto')[0].fields.dateOfPhoto)).toContain('1950-05-26');
});

test('typing something and taking it back saves nothing', async ({ page }) => {
  const { place, server } = await openPhoto(page);
  await place.pressSequentially('Hr');
  await place.press('Backspace');
  await place.press('Backspace');
  await place.press('Tab');
  await quiet(page);
  expect(server.written.filter(item => item.path.endsWith('photos/one'))).toHaveLength(0);
});

test('closing the photo from the field saves the text', async ({ page }) => {
  const { place, saves } = await openPhoto(page);
  await place.pressSequentially('Brezová');
  await page.keyboard.press('Escape');
  await expect(place).toHaveCount(0);
  await expect.poll(() => saves('location').length).toBe(1);
});

test('text still being typed is saved when the page is hidden, and closing the page asks', async ({ page }) => {
  const { place, saves } = await openPhoto(page);
  await place.pressSequentially('Brezová');
  const asks = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  expect(await asks()).toBe(true);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect.poll(() => saves('location').length).toBe(1);
  await expect.poll(asks).toBe(false);
});

test('a long text is saved every minute while it is typed', async ({ page }) => {
  await page.clock.install();
  const { place, saves } = await openPhoto(page);
  await place.pressSequentially('Brez');
  await page.clock.runFor(30_000);
  await place.pressSequentially('ová');
  expect(saves('location')).toHaveLength(0);
  await page.clock.runFor(31_000);
  await expect.poll(() => saves('location').length).toBe(1);
  expect(JSON.stringify(saves('location')[0].fields.location)).toContain('Brezová');
});

test('a document field is saved once, when it is left', async ({ page }) => {
  const { server } = await openCloudApp(page, { data: data() });
  await page.getByRole('button', { name: 'Documents', exact: true }).first().click();
  await page.locator('.doc-tile').click();
  const notes = page.getByRole('textbox', { name: 'Internal notes', exact: true });
  await notes.waitFor();
  server.written.length = 0;
  const saves = () => savesOf(server, 'documentNotes/d', 'notes');
  await notes.pressSequentially('From the attic', { delay: 30 });
  await quiet(page);
  expect(saves()).toHaveLength(0);
  await page.getByRole('textbox', { name: 'Description', exact: true }).focus();
  await expect.poll(() => saves().length).toBe(1);
  await quiet(page);
  expect(saves()).toHaveLength(1);
  expect(JSON.stringify(saves()[0].fields.notes)).toContain('From the attic');
});
