import { test, expect } from '@playwright/test';
import { addressOf, archive, letter, openCloudApp, photo } from './cloud-app.mjs';

const kept = () => archive({
  photos: { one: photo('one', { description: 'Garden', notes: undefined }), old: photo('old', { description: 'Lake', notes: 'Not moved yet' }) }, documents: { letter: letter('letter', { notes: undefined }) },
  photoNotes: { one: { notes: 'Album 3' } }, documentNotes: { letter: { notes: 'Found in the attic' } }, photoFiles: { one: { scans: { 'one-legacy-v1': { fileName: 'one.png', back: '1950' } } } },
});
const clean = data => JSON.parse(JSON.stringify(data));

const openPhoto = (page, name) => page.getByRole('link', { name }).first().click();
const notes = page => page.getByRole('dialog').getByRole('textbox', { name: 'Internal notes', exact: true });
const by = { changedBy: addressOf('anna'), changedVia: 'app' };

test('a relative does not even ask for the internal notes and file details', async ({ page }) => {
  const { server } = await openCloudApp(page, { role: 'relative', data: clean(kept()) });
  await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
  await expect(page.locator('.doc-tile')).toHaveCount(1);
  expect(server.sent.join()).toContain('"documents"');
  expect(server.sent.join()).not.toMatch(/photoNotes|documentNotes|photoFiles/);
});

test('an editor finds and changes the notes of a photo, which are stored apart from it', async ({ page }) => {
  const { records } = await openCloudApp(page, { role: 'editor', data: clean(kept()) });
  await page.getByRole('searchbox').first().fill('Album 3');
  await expect(page.locator('.rk-title-meta')).toContainText('1 photo');
  await openPhoto(page, /Garden/);
  await expect(notes(page)).toHaveValue('Album 3');
  await notes(page).fill('Album 4'); await notes(page).blur();
  await expect.poll(() => records.photoNotes.one).toEqual({ notes: 'Album 4', ...by });
  expect(records.photoFiles.one).toEqual({ scans: { 'one-legacy-v1': { fileName: 'one.png', back: '1950' } } });
  expect(records.photos.one.notes).toBeUndefined();
});

test('notes that were not moved yet are shown, and move when they are changed', async ({ page }) => {
  const { records } = await openCloudApp(page, { role: 'editor', data: clean(kept()) });
  await openPhoto(page, /Lake/);
  await expect(notes(page)).toHaveValue('Not moved yet');
  await notes(page).fill('Moved'); await notes(page).blur();
  await expect.poll(() => records.photoNotes.old?.notes).toBe('Moved');
  expect(records.photos.old.notes).toBeUndefined();
});

test('the notes of a document are kept apart, too, also when they are changed with its pages', async ({ page }) => {
  const { records } = await openCloudApp(page, { role: 'editor', data: clean(kept()) });
  await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
  await page.locator('.doc-tile').click();
  await expect(notes(page)).toHaveValue('Found in the attic');
  await notes(page).fill('In the cellar');
  await page.getByRole('button', { name: /^Move page later: 1/ }).click();
  await expect.poll(() => records.documentNotes.letter).toEqual({ notes: 'In the cellar', ...by });
  await expect.poll(() => records.documents.letter.pages.map(item => item.id)).toEqual(['2', '1']);
  expect(records.documents.letter.notes).toBeUndefined();
});

test('the notes and file details go with a deleted photo', async ({ page }) => {
  const { records } = await openCloudApp(page, { data: clean(kept()) });
  await openPhoto(page, /Garden/);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await expect.poll(() => records.photos.one).toBeUndefined();
  await expect.poll(() => records.photoNotes.one).toBeUndefined();
  await expect.poll(() => records.photoFiles.one).toBeUndefined();
});
