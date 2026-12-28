import { test, expect } from '@playwright/test';

const KEY = 'ancestry-lens-settings';
const EMPTY = { en: 'No photos found', sk: 'Nenašli sa žiadne fotky' };

const visit = async (browser, baseURL, locale, storage = {}) => {
  const context = await browser.newContext({ locale, baseURL, storageState: { cookies: [], origins: [{ origin: baseURL, localStorage:
    Object.entries({ 'ancestry-lens-recognition-paused': 'true', 'ancestry-lens-similarity-paused': 'true', 'ancestry-lens-duplicates-paused': 'true', ...storage }).map(([name, value]) => ({ name, value })) }] } });
  const page = await context.newPage();
  await page.goto('/');
  return page;
};

for (const [locale, language] of [['sk-SK', 'sk'], ['sk', 'sk'], ['cs-CZ', 'sk'], ['en-US', 'en'], ['de-DE', 'en'], ['pl-PL', 'en']]) {
  test(`the first visit with a browser in ${locale} is in ${language}`, async ({ browser, baseURL }) => {
    const page = await visit(browser, baseURL, locale);
    await expect(page.getByText(EMPTY[language])).toBeVisible();
    await page.context().close();
  });
}

test('a chosen language wins over the language of the browser', async ({ browser, baseURL }) => {
  for (const [locale, language] of [['sk-SK', 'en'], ['cs-CZ', 'en'], ['en-US', 'sk']]) {
    for (const storage of [{ [KEY]: JSON.stringify({ language, storageType: 'local' }) }, { 'ancestry-lens-lang': language }]) {
      const page = await visit(browser, baseURL, locale, storage);
      await expect(page.getByText(EMPTY[language])).toBeVisible();
      await page.context().close();
    }
  }
});

test('settings that cannot be read or name no known language follow the browser', async ({ browser, baseURL }) => {
  const unknown = await visit(browser, baseURL, 'cs-CZ', { [KEY]: JSON.stringify({ language: 'xx', storageType: 'local' }) });
  await expect(unknown.getByText(EMPTY.sk)).toBeVisible();
  await unknown.context().close();
  const broken = await visit(browser, baseURL, 'sk-SK', { [KEY]: '{"language":' });
  await expect(broken.getByRole('alert').filter({ hasText: 'Archív sa nepodarilo otvoriť.' })).toBeVisible();
  await broken.context().close();
});
