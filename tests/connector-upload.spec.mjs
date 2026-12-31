import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import UTIF from 'utif2';
import { loadSource } from './metadata-files.mjs';
import { fakeWorkers, stored } from './suggestion-fixtures.mjs';

// One file added with the app and with the connector has to give the same photo.
const [TITLE, COMMENT, KEYWORDS] = [40091, 40092, 40094];
for (const tag of [TITLE, COMMENT, KEYWORDS]) UTIF._types.basic.rest[tag] = 1;
const scan = texts => Buffer.from(UTIF.encodeImage(new Uint8Array(600 * 400 * 4).fill(255), 600, 400,
  Object.fromEntries(Object.entries(texts).map(([tag, text]) => [`t${tag}`, Array.from(Buffer.from(`${text}\0`, 'utf16le'))]))));
const FILES = {
  'an unsure year': { [TITLE]: 'Pri jazere', [COMMENT]: 'cca 1990', [KEYWORDS]: 'Miesto: Vzorovo?;pôvodný sken: img7;Osoba: Eva Vzorová' },
  'a certain day': { [COMMENT]: '5. 8. 1960 – dvor', [KEYWORDS]: 'Formát: 9x13 cm' },
  'no texts': {},
};
const compared = ({ fileName, dateOfPhoto, unconfirmed, location, description, aiMetadata, fileDetails, people, tags }) =>
  ({ fileName, dateOfPhoto, unconfirmed, location, description, aiMetadata, people, tags, details: Object.values(fileDetails ?? {}) });

let folder;
test.beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'ftb-both-ways-')); });
test.afterAll(() => rm(folder, { recursive: true, force: true }));

for (const mode of ['manual', 'automatic']) for (const [name, texts] of Object.entries(FILES)) {
  test(`the app and the connector read a file with ${name} alike (${mode})`, async ({ page }) => {
    const file = path.join(folder, 'scan.tif'), buffer = scan(texts);
    await writeFile(file, buffer);
    const { prepareUploadFile, newPhotoRecord } = await loadSource('mcp/src/upload.ts', 'node');
    const prepared = await prepareUploadFile(file), record = newPhotoRecord('p', 'address', prepared, mode === 'automatic');
    expect(Object.keys(record.fileDetails)).toEqual(['p-legacy-v1']);
    const { path: given, ...details } = record.fileDetails['p-legacy-v1'];
    expect(given).toBe(file);
    if (mode === 'automatic') expect(record.autoSuggestions).toMatchObject({ faces: true, metadata: true });
    else expect(record.autoSuggestions?.faces || record.autoSuggestions?.metadata || false).toBe(false);

    await fakeWorkers(page, 0);
    await page.goto('/');
    await page.evaluate(async mode => {
      const { storageService } = await import('/services/storageService.ts');
      storageService.saveSettings({ language: 'en', storageType: 'local', suggestionMode: mode });
    }, mode);
    await page.reload();
    await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
    await page.locator('input[type=file]').setInputFiles({ name: 'scan.tif', mimeType: 'image/tiff', buffer });
    await expect(page.getByRole('status')).toContainText('Import finished');
    const [photo] = await stored(page);
    expect(compared({ ...record, fileDetails: { p: details } })).toEqual(compared(photo));
  });
}
