import { test, expect } from '@playwright/test';

// A small Slovak family with photos: enough to scroll, search and walk through.
const seed = async (page, { photos = 3 } = {}) => {
  await page.goto('/');
  await page.evaluate(async photos => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const person = (id, name, relationshipGender, extra = {}) => ({ id, name, relationshipGender, ...extra });
    await storageService.saveFamilyTree({
      rootId: 'me',
      people: [
        person('me', 'Filip Kováč', 'male', { birthDate: '1985' }), person('sis', 'Eva Kováčová', 'female'),
        person('dad', 'Štefan Kováč', 'male', { birthDate: '1950', deathDate: '2010-05' }), person('mum', 'Mária Kováčová', 'female', { maidenName: 'Ďurišová' }),
        person('grandpa', 'Ján Kováč', 'male', { birthDate: '1920' }), person('grandma', 'Žofia Kováčová', 'female'),
        person('uncle', 'Ľudovít Kováč', 'male'),
      ],
      families: [
        { id: 'f1', parentIds: ['dad', 'mum'], childIds: ['me', 'sis'] },
        { id: 'f2', parentIds: ['grandpa', 'grandma'], childIds: ['dad', 'uncle'] },
      ],
    });
    const canvas = document.createElement('canvas');
    canvas.width = 300; canvas.height = 400;
    canvas.getContext('2d').fillRect(0, 0, 300, 400);
    const originalUrl = canvas.toDataURL();
    for (let index = 1; index <= photos; index++) {
      await storageService.savePhoto({
        id: `p${index}`, fileName: `p${index}.png`, originalUrl, uploadDate: index, dateOfPhoto: String(1950 + index), isRestoring: false, tags: [],
        description: ['Žatva pri Dunaji', 'Svadba', 'Výlet'][index - 1] || `Photo ${index}`, location: index === 1 ? 'Šaľa' : index === 2 ? 'Žilina' : 'Senica',
        people: index === 1 ? ['Štefan Kováč'] : [], faceTags: index === 1 ? [{ id: 'face-1', name: 'Štefan Kováč', x: 40, y: 40 }] : [],
      });
    }
  }, photos);
  await page.reload();
  await expect(page.getByRole('img', { name: 'Žatva pri Dunaji', exact: true })).toBeVisible();
};
const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const viewer = page => page.getByRole('dialog', { name: 'Photo viewer', exact: true });
const openPhoto = (page, name) => page.getByRole('img', { name, exact: true }).click();
const openTree = async page => {
  await page.getByRole('button', { name: 'Family tree', exact: true }).first().click();
  await expect(page.getByTestId('family-tree-canvas')).toBeVisible();
};
const details = page => page.locator('#family-tree-details');
const selectedName = page => details(page).getByRole('heading', { level: 2 });
const shown = page => page.locator('main img').evaluateAll(images => images.map(image => image.alt));

test('photos open for editing by default', async ({ page }) => {
  await seed(page);
  await expect(page.getByRole('switch', { name: 'Edit mode', exact: true })).toBeChecked();
  await openPhoto(page, 'Svadba');
  await expect(editor(page)).toBeVisible();
});

test('the gallery stays still behind an open photo and keeps its place and width', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  await seed(page, { photos: 40 });
  await page.evaluate(() => window.scrollTo(0, 300));
  const before = await page.evaluate(() => ({ y: window.scrollY, width: document.querySelector('main').getBoundingClientRect().width }));
  expect(before.y).toBe(300);
  await page.locator('main img').nth(8).click();
  await expect(editor(page)).toBeVisible();
  const opened = await page.evaluate(() => ({ y: window.scrollY, width: document.querySelector('main').getBoundingClientRect().width }));
  expect(opened.width).toBeCloseTo(before.width, 0);
  const start = opened.y;
  await page.mouse.move(400, 350); // over the photo
  await page.mouse.wheel(0, 600);
  await page.mouse.move(1000, 350); // over the form, past its end
  for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(start);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(start);
});

test('people tags on the photo can be hidden, stay hidden on the next photo, and return for tagging', async ({ page }) => {
  await seed(page);
  await openPhoto(page, 'Žatva pri Dunaji');
  const marker = editor(page).getByRole('button', { name: 'Remove face tag: Štefan Kováč' });
  const marks = editor(page).locator('img[alt="Main view"] ~ div');
  await expect(marks).toHaveCount(1);
  const toggle = editor(page).getByRole('button', { name: 'Hide people tags', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(marks).toHaveCount(0);
  await expect(marker).toHaveCount(0);
  await expect(editor(page).getByText('Štefan Kováč (1950 - 2010)', { exact: true })).toBeVisible(); // the person stays on the photo
  await page.keyboard.press('ArrowRight');
  await expect(page.getByLabel('Photo position', { exact: true })).toHaveText('2 / 3');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(marks).toHaveCount(0);
  await editor(page).getByRole('button', { name: 'Tag People', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(marks).toHaveCount(1);
});

test('photo search ignores case and diacritics and takes words in any order', async ({ page }) => {
  await seed(page);
  const search = page.getByPlaceholder('Search memories, people, places...');
  for (const [text, expected] of [
    ['zatva', ['Žatva pri Dunaji']], ['ŽATVA', ['Žatva pri Dunaji']], ['stefan', ['Žatva pri Dunaji']], ['dunaji zatva sala', ['Žatva pri Dunaji']],
    ['zilina', ['Svadba']], ['žílina', ['Svadba']], ['  ', ['Žatva pri Dunaji', 'Svadba', 'Výlet']], ['zatva zilina', []],
  ]) {
    await search.fill(text);
    await expect.poll(() => shown(page), { message: text }).toEqual(expected);
  }
});

test('the people picker in the editor and in the tree finds names without diacritics', async ({ page }) => {
  await seed(page);
  await openPhoto(page, 'Svadba');
  const picker = editor(page).getByRole('combobox', { name: 'Person name', exact: true });
  await picker.fill('ludovit');
  await expect(editor(page).getByRole('listbox').getByRole('option').first()).toHaveText('Ľudovít Kováč (? - ?)');
  await picker.press('Enter');
  await expect(editor(page).getByRole('button', { name: 'Remove person: Ľudovít Kováč (? - ?)', exact: true })).toBeVisible();
  await picker.fill('KOVAC ZOFIA');
  await expect(editor(page).getByRole('listbox').getByRole('option').first()).toContainText('Žofia Kováčová');
  await page.keyboard.press('Escape'); // closes the list only
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);

  await openTree(page);
  await details(page).getByRole('button', { name: 'Add spouse', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add spouse', exact: true });
  await dialog.getByRole('combobox').fill('maria');
  await expect(dialog.getByRole('option').first()).toHaveText('Mária Kováčová (? - ?)');
});

test('filters can be searched, and Enter ticks the first match', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'All places', exact: true }).click();
  const places = page.getByRole('group', { name: 'All places', exact: true });
  const search = places.getByRole('searchbox', { name: 'Search the list', exact: true });
  await expect(search).toBeFocused();
  await search.fill('sala');
  await expect(places.getByRole('checkbox')).toHaveCount(1);
  await search.press('Enter');
  await expect.poll(() => shown(page)).toEqual(['Žatva pri Dunaji']);
  await search.fill('zzz');
  await expect(places.getByRole('status')).toHaveText('Nothing matches');
  await expect(places.getByRole('button', { name: 'Clear selection', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(places).toHaveCount(0);
  await page.getByRole('button', { name: 'All places', exact: true }).click();
  await expect(places.getByRole('checkbox')).toHaveCount(3); // the search starts empty again
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'All people', exact: true }).click();
  const people = page.getByRole('group', { name: 'All people', exact: true });
  await people.getByRole('searchbox').fill('fathers family');
  await expect(people.getByRole('checkbox')).toHaveCount(0);
  await people.getByRole('searchbox').fill("father's");
  await expect(people.getByRole('checkbox', { name: /My father's family/ })).toBeVisible();
  await people.getByRole('searchbox').fill('stefan');
  await expect(people.getByRole('checkbox')).toHaveCount(1);
});

test('the tree search finds people by name, maiden name or year and shows them', async ({ page }) => {
  await seed(page);
  await openTree(page);
  const search = page.getByRole('combobox', { name: 'Find a person', exact: true });
  await search.fill('stefan');
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('option')).toContainText('Štefan Kováč (1950 - 2010)');
  await search.press('Enter');
  await expect(selectedName(page)).toHaveText(/^Štefan Kováč/);
  await expect(search).toHaveValue('');
  const card = page.locator('.ft-node[data-person-id="dad"]');
  const canvas = await page.getByTestId('family-tree-canvas').boundingBox();
  const box = await card.boundingBox();
  expect(box.x + box.width / 2).toBeCloseTo(canvas.x + canvas.width / 2, -1);
  expect(box.y + box.height / 2).toBeCloseTo(canvas.y + canvas.height / 2, -1);
  await search.fill('durisova');
  await page.getByRole('option', { name: /Mária Kováčová/ }).click();
  await expect(selectedName(page)).toHaveText(/^Mária Kováčová/);
  await search.fill('1920');
  await expect(page.getByRole('option')).toHaveText(/Ján Kováč/);
  await search.fill('nobody');
  await expect(page.getByRole('status').filter({ hasText: 'Nothing matches' })).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(details(page)).toBeVisible(); // Escape only left the search
});

test('searching from the fan chart shows people outside it in the tree', async ({ page }) => {
  await seed(page);
  await openTree(page);
  await page.getByTestId('tree-view-fan').click();
  const search = page.getByRole('combobox', { name: 'Find a person', exact: true });
  await search.fill('zofia');
  await search.press('Enter');
  await expect(page.getByTestId('family-tree-canvas')).toHaveAttribute('data-chart-view', 'fan');
  await expect(selectedName(page)).toHaveText(/^Žofia/);
  await search.fill('ludovit');
  await search.press('Enter');
  await expect(page.getByTestId('family-tree-canvas')).toHaveAttribute('data-chart-view', 'tree');
  await expect(selectedName(page)).toHaveText(/^Ľudovít/);
});

test('arrow keys walk through relatives and return the way they came', async ({ page }) => {
  await seed(page);
  await openTree(page);
  await page.locator('.ft-node[data-person-id="sis"]').click();
  await page.keyboard.press('ArrowUp');
  const parent = await selectedName(page).textContent();
  expect(parent).toMatch(/Štefan|Mária/);
  await page.keyboard.press('ArrowDown');
  await expect(selectedName(page)).toHaveText(/^Eva/);
  await page.keyboard.press('ArrowUp');
  if (/Mária/.test(await selectedName(page).textContent())) {
    const [dad, mum] = await Promise.all(['dad', 'mum'].map(id => page.locator(`.ft-node[data-person-id="${id}"]`).boundingBox()));
    await page.keyboard.press(dad.x < mum.x ? 'ArrowLeft' : 'ArrowRight');
  }
  await expect(selectedName(page)).toHaveText(/^Štefan/);
  await page.keyboard.press('ArrowUp');
  await expect(selectedName(page)).toHaveText(/^(Ján|Žofia)/);
  await expect(page.locator('.ft-node-selected')).toBeFocused();
  const before = await selectedName(page).textContent();
  await page.keyboard.press('ArrowUp'); // nobody further up
  await expect(selectedName(page)).toHaveText(before);

  // Shift pans instead, and typing never moves to another person.
  const world = page.locator('.ft-world');
  const place = await world.getAttribute('style');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(world).not.toHaveAttribute('style', place);
  await expect(selectedName(page)).toHaveText(before);
  await details(page).getByRole('button', { name: 'Edit details', exact: true }).click();
  await page.keyboard.press('ArrowDown');
  await details(page).getByRole('button', { name: 'Save person', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(selectedName(page)).toHaveText(before);
});

test('arrow keys follow the rings of the fan chart', async ({ page }) => {
  await seed(page);
  await openTree(page);
  await page.getByTestId('tree-view-fan').click();
  await page.keyboard.press('ArrowUp');
  await expect(selectedName(page)).toHaveText(/^Štefan/);
  await page.keyboard.press('ArrowRight');
  await expect(selectedName(page)).toHaveText(/^Mária/);
  await page.keyboard.press('ArrowDown');
  await expect(selectedName(page)).toHaveText(/^Filip/);
});

test('arrow keys lead from the children in the center of the fan chart to both parents and back', async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const tree = await storageService.loadFamilyTree();
    tree.people.push({ id: 'wife', name: 'Jana Kováčová' }, { id: 'wifemum', name: 'Oľga Malá', relationshipGender: 'female' }, { id: 'kid1', name: 'Adam Kováč' }, { id: 'kid2', name: 'Nina Kováčová' });
    tree.families.push({ id: 'us', parentIds: ['me', 'wife'], childIds: ['kid1', 'kid2'] }, { id: 'hers', parentIds: ['wifemum'], childIds: ['wife'] });
    await storageService.saveFamilyTree(tree);
  });
  await page.reload();
  await openTree(page);
  await page.getByTestId('tree-view-fan').click();
  for (const [key, name] of [['ArrowRight', 'Jana'], ['ArrowUp', 'Oľga'], ['ArrowDown', 'Jana'], ['ArrowDown', 'Adam'], ['ArrowRight', 'Nina'], ['ArrowUp', 'Filip'], ['ArrowUp', 'Štefan']]) {
    await page.keyboard.press(key);
    await expect(selectedName(page)).toHaveText(new RegExp(`^${name}`));
  }
});

test('Escape closes the open photo in both modes, but first whatever is open above it', async ({ page }) => {
  await seed(page);
  await openPhoto(page, 'Svadba');
  await editor(page).getByRole('button', { name: 'Jobs', exact: true }).click();
  await expect(page.locator('#jobs-popup')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#jobs-popup')).toHaveCount(0);
  await expect(editor(page)).toBeVisible();
  await editor(page).getByRole('button', { name: 'View mode', exact: true }).click();
  await expect(viewer(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer(page)).toHaveCount(0);
  await openPhoto(page, 'Výlet');
  await expect(viewer(page)).toBeVisible();
});

test('Escape closes the person beside the tree, and choosing someone brings the details back', async ({ page }) => {
  await seed(page);
  await openTree(page);
  await expect(details(page)).toBeVisible();
  await details(page).getByRole('button', { name: 'Edit details', exact: true }).click();
  await page.keyboard.press('Escape'); // leaves the form
  await expect(details(page).getByRole('button', { name: 'Edit details', exact: true })).toBeVisible();
  await details(page).getByRole('button', { name: 'Delete person', exact: true }).last().scrollIntoViewIfNeeded();
  await page.keyboard.press('Escape');
  await expect(details(page)).toBeHidden();
  await page.locator('.ft-node[data-person-id="uncle"]').click();
  await expect(details(page)).toBeVisible();
  await details(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(details(page)).toBeHidden();
  await page.getByRole('button', { name: 'Person details', exact: true }).click();
  await expect(selectedName(page)).toHaveText(/^Ľudovít/);
});

test('the tree search fits phones without covering the controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.locator('nav').getByRole('button', { name: 'Family tree', exact: true }).last().click();
  const search = page.getByRole('combobox', { name: 'Find a person', exact: true });
  await expect(search).toBeVisible();
  const box = await search.boundingBox();
  const toolbar = await page.getByRole('toolbar').boundingBox();
  expect(box.y + box.height).toBeLessThan(toolbar.y);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await search.fill('jan');
  await page.getByRole('option', { name: /Ján Kováč/ }).click();
  await expect(details(page)).toHaveClass(/ft-details-open/);
  const card = await page.locator('.ft-node[data-person-id="grandpa"]').boundingBox();
  const sheet = await details(page).boundingBox();
  await expect.poll(async () => (await details(page).boundingBox()).y).toBeLessThanOrEqual(sheet.y);
  expect(card.y).toBeGreaterThan(box.y + box.height);
  await page.keyboard.press('Escape');
  await expect(details(page)).not.toHaveClass(/ft-details-open/);
});
