import { test, expect } from '@playwright/test';

const seed = async page => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local', slideSeconds: 1 });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    const originalUrl = canvas.toDataURL();
    for (const [index, location] of ['Senica', 'Gbely', 'Senica', 'Senica'].entries()) {
      await storageService.savePhoto({ id: `slide-${index + 1}`, fileName: `slide-${index + 1}.png`, originalUrl, uploadDate: 1,
        dateOfPhoto: String(1960 + index), location, description: `Slide ${index + 1}`, people: [], tags: [], faceTags: [], isRestoring: false });
    }
  });
  await page.reload();
};
const slideshow = page => page.getByRole('dialog', { name: 'Slideshow', exact: true });
const current = page => slideshow(page).locator('img').getAttribute('alt');

test('Play presents the filtered gallery with pause, back, forward, shuffle and repeat', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'All places', exact: true }).click();
  await page.getByRole('group', { name: 'All places', exact: true }).getByRole('checkbox', { name: 'Senica', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(slideshow(page)).toBeVisible();
  await expect(slideshow(page).getByLabel('Photo position')).toHaveText('1 / 3');
  expect(await current(page)).toBe('Slide 1');
  await expect(slideshow(page).getByRole('progressbar', { name: 'Time on this photo', exact: true })).toBeVisible();

  // Plays on by itself (one second per photo here), skipping the filtered-out Gbely photo.
  await expect.poll(() => current(page), { timeout: 4000 }).toBe('Slide 3');

  await slideshow(page).getByRole('button', { name: 'Pause', exact: true }).click();
  const paused = await current(page);
  await page.waitForTimeout(2500);
  expect(await current(page)).toBe(paused);

  await slideshow(page).getByRole('button', { name: 'Previous photo', exact: true }).click();
  await slideshow(page).getByRole('button', { name: 'Previous photo', exact: true }).click();
  await expect.poll(() => current(page)).toBe(paused === 'Slide 3' ? 'Slide 4' : 'Slide 1');
  // Next and previous loop at both ends.
  await slideshow(page).getByRole('button', { name: 'Previous photo', exact: true }).click();
  await slideshow(page).getByRole('button', { name: 'Next photo', exact: true }).click();
  await slideshow(page).getByRole('button', { name: 'Next photo', exact: true }).click();
  await expect.poll(() => current(page)).toBe(paused === 'Slide 3' ? 'Slide 1' : 'Slide 3');

  const shuffle = slideshow(page).getByRole('button', { name: 'Shuffle', exact: true });
  const before = await current(page);
  await shuffle.click();
  await expect(shuffle).toHaveAttribute('aria-pressed', 'true');
  expect(await current(page)).toBe(before); // shuffling keeps the photo on screen
  await shuffle.click();
  await expect(shuffle).toHaveAttribute('aria-pressed', 'false');

  // Repeat cycles off → all → one → off.
  await slideshow(page).getByRole('button', { name: 'Repeat', exact: true }).click();
  await expect(slideshow(page).getByRole('button', { name: 'Repeat all', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await slideshow(page).getByRole('button', { name: 'Repeat all', exact: true }).click();
  await slideshow(page).getByRole('button', { name: 'Repeat this photo', exact: true }).click();
  await expect(slideshow(page).getByRole('button', { name: 'Repeat', exact: true })).toHaveAttribute('aria-pressed', 'false');

  // Repeat off: playing through stops on the last photo.
  while (await current(page) !== 'Slide 4') await slideshow(page).getByRole('button', { name: 'Next photo', exact: true }).click();
  await slideshow(page).getByRole('button', { name: 'Play', exact: true }).click();
  await expect(slideshow(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 4000 });
  expect(await current(page)).toBe('Slide 4');

  await page.keyboard.press('Escape');
  await expect(slideshow(page)).toHaveCount(0);
});

test('Play is only on the gallery page', async ({ page }) => {
  await seed(page);
  await expect(page.getByRole('button', { name: 'Play slideshow', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Family tree', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Play slideshow', exact: true })).toHaveCount(0);
});

test('seconds per photo is a setting, 10 by default', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const seconds = page.getByLabel('Slideshow: seconds per photo');
  await expect(seconds).toHaveValue('10');
  await seconds.fill('15');
  await page.getByRole('button', { name: 'Save Configuration', exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('ancestry-lens-settings')).slideSeconds)).toBe(15);
});

test('Play is greyed out with an explanation when no photo matches', async ({ page }) => {
  await seed(page);
  await page.getByPlaceholder('Search memories, people, places...').fill('nothing matches this');
  const play = page.getByRole('button', { name: 'Play slideshow', exact: true });
  await expect(play).toHaveAttribute('aria-disabled', 'true');
  await expect(play).toHaveAttribute('title', 'No photos to play. Upload some, or clear the filters.');
  await play.click({ force: true }); // aria-disabled keeps it focusable with its tooltip; clicking does nothing
  await expect(page.getByRole('dialog', { name: 'Slideshow', exact: true })).toHaveCount(0);
});

test('people names can be shown on the photo, and the player can go full screen', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local', slideSeconds: 60 });
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 400;
    canvas.getContext('2d').fillRect(0, 0, 600, 400);
    await storageService.savePhoto({ id: 'tagged', fileName: 'tagged.png', originalUrl: canvas.toDataURL(), uploadDate: 1, dateOfPhoto: '1968',
      description: 'Tagged photo', people: ['Anna', 'Ján', 'Mária'], tags: [], isRestoring: false,
      faceTags: [{ id: 'a', name: 'Anna', x: 30, y: 40 }, { id: 'j', name: 'Ján', x: 70, y: 45 }] });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  const show = slideshow(page).getByRole('button', { name: 'Show people', exact: true });
  await expect(show).toHaveAttribute('aria-pressed', 'false');
  await expect(slideshow(page).getByRole('list', { name: 'People in this photo' })).toHaveCount(0);

  await show.click();
  const names = slideshow(page).getByRole('list', { name: 'People in this photo' });
  await expect(names.getByRole('listitem')).toHaveText(['Anna', 'Ján']);
  await expect(slideshow(page).getByText('Mária', { exact: true })).toBeVisible(); // tagged without a face position: under the caption
  // Anna's label sits left of Ján's, where their faces are.
  const [anna, jan] = await names.getByRole('listitem').evaluateAll(items => items.map(item => item.getBoundingClientRect().x));
  expect(anna).toBeLessThan(jan);

  // T toggles too, and the choice is remembered for the next slideshow.
  await page.keyboard.press('t');
  await expect(slideshow(page).getByRole('button', { name: 'Show people', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('t');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(slideshow(page).getByRole('button', { name: 'Hide people', exact: true })).toHaveAttribute('aria-pressed', 'true');

  const full = slideshow(page).getByRole('button', { name: 'Full screen', exact: true });
  await full.click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute('aria-label') ?? null)).toBe('Slideshow');
  await slideshow(page).getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
});

test('a TV remote drives the slideshow: arrows, OK, the controls row, media keys and Back', async ({ page }) => {
  await seed(page);
  const remote = code => page.evaluate(keyCode => {
    const event = new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { get: () => keyCode });
    (document.activeElement || document.body).dispatchEvent(event);
  }, code);
  const label = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));

  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(slideshow(page)).toBeVisible();
  // On the photo: OK pauses, ← → change the photo.
  await page.keyboard.press('Enter');
  await expect(slideshow(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  const first = await current(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => current(page)).not.toBe(first);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => current(page)).toBe(first);

  // ↓ goes to the controls (on Play); ← → move between buttons and OK presses one.
  await page.keyboard.press('ArrowDown');
  expect(await label()).toBe('Play');
  await page.keyboard.press('ArrowRight');
  expect(await label()).toBe('Next photo');
  await page.keyboard.press('Enter');
  await expect.poll(() => current(page)).toBe('Slide 2');
  await page.keyboard.press('ArrowRight');
  expect(await label()).toBe('Repeat');
  // ↑ returns to the photo, where → is the next photo again; Back in the controls also only leaves them.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => current(page)).toBe('Slide 3');
  await page.keyboard.press('ArrowDown');
  await remote(10009);
  await expect(slideshow(page)).toBeVisible();
  expect(await label()).toBe('Slideshow');

  // Media keys (Samsung Tizen codes): play/pause, next, previous.
  await remote(10252);
  await expect(slideshow(page).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await remote(10252);
  await expect(slideshow(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await remote(10233);
  await expect.poll(() => current(page)).toBe('Slide 4');
  await remote(10232);
  await expect.poll(() => current(page)).toBe('Slide 3');

  // Back on the remote closes it; so does the browser's Back, without leaving the app.
  await remote(10009);
  await expect(slideshow(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(slideshow(page)).toBeVisible();
  await page.goBack();
  await expect(slideshow(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Play slideshow', exact: true })).toBeVisible();
});
