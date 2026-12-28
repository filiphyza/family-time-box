import { test, expect } from '@playwright/test';

test('the line under the title counts the people on the shown photos, not everyone in the tree', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const person = (id, name) => ({ id, name });
    await storageService.saveFamilyTree({ version: 1, rootId: 'anna', families: [],
      people: [person('anna', 'Anna Malá'), person('jan', 'Ján Malý'), person('eva', 'Eva Nová'), person('ida', 'Ida Stará')] });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    // Anna is on two photos; the neighbour has no card in the tree; Eva and Ida are on none.
    for (const [id, year, people] of [['garden', '1960', ['Anna Malá', 'Ján Malý']], ['yard', '1970', ['Anna Malá', 'Neighbour']], ['house', '1980', []]]) {
      await storageService.savePhoto({ id, dateOfPhoto: year, people, fileName: `${id}.png`, originalUrl: canvas.toDataURL(),
        description: id, tags: [], faceTags: [], uploadDate: 1, isRestoring: false });
    }
  });
  await page.reload();
  const meta = page.locator('.rk-title-meta');
  await expect(meta).toHaveText('3 photos · 1960–1980 · 3 people');

  const search = page.getByRole('searchbox').or(page.getByPlaceholder(/search/i)).first();
  await search.fill('yard');
  await expect(meta).toHaveText('1 photos · 1970 · 2 people');
  await search.fill('house');
  await expect(meta).toHaveText('1 photos · 1980');
});
