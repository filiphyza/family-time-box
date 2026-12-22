import { test, expect } from '@playwright/test';

const seed = async (page, settings = {}) => {
  await page.goto('/');
  await page.evaluate(async settings => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local', ...settings });
    const canvas = document.createElement('canvas');
    canvas.width = 30; canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 30, 40);
    const originalUrl = canvas.toDataURL();
    const base = { originalUrl, uploadDate: 1, people: [], tags: [], faceTags: [], isRestoring: false };
    await storageService.savePhoto({ ...base, id: 'both', fileName: 'both.png', description: 'Both', dateOfPhoto: '1960', location: 'Senica' });
    await storageService.savePhoto({ ...base, id: 'date', fileName: 'date.png', description: 'Date only', dateOfPhoto: '1961', location: ' ' });
    await storageService.savePhoto({ ...base, id: 'place', fileName: 'place.png', description: 'Place only', location: 'Gbely', unconfirmed: { location: true } });
    await storageService.savePhoto({ ...base, id: 'none', fileName: 'none.png', description: 'Neither' });
    await storageService.savePhoto({ ...base, id: 'long', fileName: 'long.png', description: 'Long', dateOfPhoto: '1962-05-14', location: 'Kúpele Rajecké Teplice, okres Žilina, Žilinský kraj, Slovensko' });
  }, settings);
  await page.reload();
};
const meta = (page, name) => page.locator('.rk-tile', { hasText: name }).locator('.rk-tile-meta');
const toggle = async (page, on) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const box = page.getByRole('checkbox', { name: /^Show places in Photos/ });
  await expect(box).toBeChecked({ checked: !on });
  await box.setChecked(on);
  await page.getByRole('button', { name: 'Save Configuration', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

test('Each photo shows its place next to the date', async ({ page }) => {
  await seed(page);
  await expect(meta(page, 'Both')).toHaveText('1960·Senica');
  await expect(meta(page, 'Date only')).toHaveText('1961');
  await expect(meta(page, 'Place only')).toHaveText('Gbely (?)');
  await expect(meta(page, 'Neither')).toHaveCount(0);
});

test('Places can be turned off in Settings, and the choice is remembered', async ({ page }) => {
  await seed(page);
  await expect(meta(page, 'Both')).toHaveText('1960·Senica');
  await toggle(page, false);
  await expect(meta(page, 'Both')).toHaveText('1960');
  await expect(meta(page, 'Place only')).toHaveCount(0);
  await page.reload();
  await expect(meta(page, 'Both')).toHaveText('1960');
  await toggle(page, true);
  await expect(meta(page, 'Both')).toHaveText('1960·Senica');
});

test('A long place is shortened instead of widening the photo, below a date that leaves no room', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await seed(page);
  const place = meta(page, 'Long').locator('.rk-tile-place');
  await expect(place).toHaveAttribute('title', /^Kúpele Rajecké Teplice/);
  const { below, shortened, inside } = await meta(page, 'Long').evaluate(element => {
    const tile = element.closest('.rk-tile').getBoundingClientRect();
    const text = element.querySelector('.rk-tile-place');
    const row = element.getBoundingClientRect();
    const date = element.querySelector('.rk-tile-date').getBoundingClientRect();
    return { below: text.getBoundingClientRect().top >= date.bottom - 1, shortened: text.scrollWidth > text.clientWidth, inside: row.left >= tile.left - 1 && row.right <= tile.right + 1 && text.getBoundingClientRect().right <= tile.right + 1 };
  });
  expect(below).toBe(true);
  expect(shortened).toBe(true);
  expect(inside).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
