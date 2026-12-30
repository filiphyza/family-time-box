import { test, expect } from '@playwright/test';

const records = [
  { id: 'complete', dateOfPhoto: '1980', location: 'Senica', people: ['Anna'] },
  { id: 'nodate', dateOfPhoto: '', location: 'Senica', people: ['Anna'] },
  { id: 'noplace', dateOfPhoto: '1981-05', location: '  ', people: ['Anna'] },
  { id: 'nobody', dateOfPhoto: '1982', location: 'Myjava', people: [] },
  { id: 'facetag', dateOfPhoto: '1983', location: 'Myjava', people: [], faceTags: [{ id: 't', name: 'Eva', x: 50, y: 50 }] },
  { id: 'guess', dateOfPhoto: '1984', location: 'Myjava', people: ['Anna'], unconfirmed: { date: true, location: true } },
  { id: 'suggested', dateOfPhoto: '1985', location: 'Myjava', people: ['Anna'], aiMetadata: { dateOfPhoto: { value: '1985' } } },
];
const start = async (page, language = 'en') => {
  await page.goto('/');
  await page.evaluate(async ({ photos, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    for (const [index, photo] of photos.entries()) await storageService.savePhoto({
      tags: [], faceTags: [], ...photo, fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), description: photo.id, isRestoring: false, uploadDate: index + 1,
    });
  }, { photos: records, language });
  await page.goto('/?page=photos');
  await expect(page.locator('main .rk-grid img')).toHaveCount(records.length);
};
const shown = async (page, ids) => expect.poll(async () => (await page.locator('main .rk-grid img').evaluateAll(images => images.map(image => image.alt))).sort()).toEqual([...ids].sort());
const button = page => page.getByRole('button', { name: 'Missing details', exact: true }).and(page.locator(':visible'));
const box = (page, name) => page.getByRole('group', { name: 'Missing details', exact: true }).getByRole('checkbox', { name, exact: true });
const query = page => new URL(page.url()).search;

test('each choice finds its photos, and several find photos missing any of them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await button(page).click();
  await box(page, 'No date').check();
  await shown(page, ['nodate']);
  await box(page, 'No place').check();
  await shown(page, ['nodate', 'noplace']);
  await box(page, 'No one tagged').check();
  await shown(page, ['nodate', 'noplace', 'nobody']);
  await box(page, 'No date').uncheck();
  await box(page, 'No place').uncheck();
  await shown(page, ['nobody']);
});

test('it narrows the other filters, stays in the address and is reset with them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await button(page).click();
  await box(page, 'No one tagged').check();
  await box(page, 'No date').check();
  await expect.poll(() => query(page)).toBe('?page=photos&missing=date,person');
  await page.goto('/?page=photos&missing=date,person');
  await shown(page, ['nodate', 'nobody']);
  await page.getByRole('searchbox').first().fill('Senica');
  await shown(page, ['nodate']);
  await page.getByRole('searchbox').first().fill('');
  await page.getByRole('spinbutton', { name: 'From' }).and(page.locator(':visible')).fill('1900');
  await shown(page, ['nobody']);
  await page.getByRole('button', { name: 'Reset all filters', exact: true }).click();
  await shown(page, records.map(({ id }) => id));
  await expect.poll(() => query(page)).toBe('?page=photos');
});

test('unknown words in the address are ignored, and documents have no such filter', async ({ page }) => {
  await start(page);
  await page.goto('/?page=photos&missing=nonsense');
  await shown(page, records.map(({ id }) => id));
  await page.goto('/?page=documents&missing=date');
  await expect(page.getByRole('searchbox')).toBeVisible();
  await expect.poll(() => query(page)).toBe('?page=documents');
  await expect(button(page)).toHaveCount(0);
});

test('a completed photo leaves the list, and Next goes on through the photos of the list', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await page.goto('/?page=photos&edit&missing=date,place');
  await shown(page, ['nodate', 'noplace']); // dated first: noplace, then nodate
  await page.locator('main .rk-tile:visible').first().click();
  await expect.poll(() => query(page)).toContain('photo=noplace');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    window.__stored = async () => (await storageService.loadPhotos()).find(photo => photo.id === 'noplace').location;
  });
  const place = page.getByLabel('Location', { exact: true }).and(page.locator(':visible')).first();
  await place.fill('Skalica');
  await place.blur();
  await expect.poll(() => page.evaluate(() => window.__stored())).toBe('Skalica');
  await page.mouse.move(1275, 400); // the arrows show while the pointer is near the edge of the window
  await page.getByRole('button', { name: 'Next photo', exact: true }).click();
  await expect.poll(() => query(page)).toContain('photo=nodate');
  await page.goto('/?page=photos&missing=date,place');
  await shown(page, ['nodate']);
});

test('on a phone it is in the filter panel, counted on the Filter button', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await start(page);
  await page.getByRole('button', { name: /^Filter/ }).click();
  await button(page).click();
  await box(page, 'No place').check();
  await box(page, 'No date').check();
  await shown(page, ['nodate', 'noplace']);
  await expect(page.getByRole('button', { name: 'Filter (2)' })).toBeVisible();
  await expect(button(page)).toContainText('No date +1');
});

for (const language of ['sk', 'en']) for (const mode of ['', '&edit']) test(`the toolbar stays on one row at 1280 px with a filter on (${language}${mode})`, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page, language);
  await page.goto(`/?page=photos${mode}&missing=date`);
  await shown(page, ['nodate']);
  const search = await page.getByRole('searchbox').first().boundingBox();
  const last = await page.getByRole('switch').boundingBox();
  expect(Math.abs(search.y + search.height / 2 - last.y - last.height / 2)).toBeLessThan(6);
  // The words in the year boxes are not cut off.
  expect(await page.locator('input[type=number]:visible').evaluateAll(inputs => inputs.filter(input => {
    const style = getComputedStyle(input), text = document.createElement('span');
    text.style.cssText = 'position:absolute;white-space:nowrap'; text.style.font = style.font; text.textContent = input.placeholder;
    document.body.append(text);
    const { width } = text.getBoundingClientRect(); text.remove();
    return width > input.offsetWidth - 2 - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 0.5;
  }).length)).toBe(0);
});
