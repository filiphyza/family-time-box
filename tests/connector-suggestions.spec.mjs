import { test, expect } from '@playwright/test';

// Suggestions written by the MCP connector: a suggested caption on a photo and pending
// family-tree changes. Nothing may become family data until a person confirms it.

const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });

async function seed(page, storageType) {
  await page.goto('/');
  await page.evaluate(async storageType => {
    const { storageService } = await import('/services/storageService.ts');
    const { emptyFamilyTree, addFamilyMember } = await import('/utils/familyTree.ts');
    storageService.saveSettings({ language: 'en', storageType });
    if (storageType === 'filesystem') {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle(`connector-suggestions-${Date.now()}`, { create: true });
      window.showDirectoryPicker = async () => folder;
      if (!await storageService.connectFileSystem()) throw new Error('Could not connect test archive');
    }
    const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 200;
    const context = canvas.getContext('2d'); context.fillStyle = '#68837a'; context.fillRect(0, 0, 300, 200);
    const caption = 'Grandpa Paul in front of the new house, July 1968.';
    await storageService.savePhoto({
      id: 'captioned', originalUrl: canvas.toDataURL(), fileName: 'house.png', uploadDate: 1, people: [], tags: [], faceTags: [],
      dateOfPhoto: '', isRestoring: false, description: caption,
      aiMetadata: { description: { value: caption, sourcePhotoIds: [], suggestedBy: 'Claude', reason: 'Same house as the 1968 photos' } },
    });
    let tree = addFamilyMember(emptyFamilyTree(), 'Anna', { type: 'self' });
    tree = addFamilyMember(tree, 'Peter', { type: 'parent', personId: tree.rootId });
    await storageService.saveFamilyTree(tree);
    const peter = tree.people.find(person => person.name === 'Peter');
    await storageService.saveTreeSuggestions({ suggestions: [
      { id: 's-grandma', kind: 'relative', personId: peter.id, relation: 'parent', name: 'Maria', details: { birthDate: '1905', locations: ['Senica'] },
        reason: 'Named on the back of a photo', suggestedBy: 'Claude', createdAt: '2026-12-12T10:00:00.000Z' },
      { id: 's-dates', kind: 'details', personId: tree.rootId, details: { birthDate: '1989' }, suggestedBy: 'Claude', createdAt: '2026-12-12T10:01:00.000Z' },
      { id: 's-impossible', kind: 'relative', personId: tree.rootId, relation: 'child', name: 'Peter', suggestedBy: 'Claude', createdAt: '2026-12-12T10:02:00.000Z' },
    ] });
  }, storageType);
  await page.reload();
}

async function stored(page) {
  return page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    if (storageService.getSettings().storageType === 'filesystem') await storageService.restoreFileSystem();
    return { tree: await storageService.loadFamilyTree(), suggestions: (await storageService.loadTreeSuggestions()).suggestions, photos: await storageService.loadPhotos() };
  });
}

for (const storageType of ['local', 'filesystem']) {
  test(`tree suggestions wait for review and apply only when confirmed (${storageType})`, async ({ page }) => {
    await seed(page, storageType);
    await page.getByRole('button', { name: 'Family tree', exact: true }).click();
    await expect(page.getByTestId('family-tree-canvas')).toBeVisible();
    // Pending suggestions are not part of the tree.
    await expect(page.getByRole('button', { name: 'Select Maria', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Suggestions: 3', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Suggested changes to the family tree', exact: true });
    await expect(dialog.getByTestId('tree-suggestion')).toHaveCount(3);
    await expect(dialog).toContainText('Add Maria (1905 - ?) as parent of Peter (? - ?)');
    await expect(dialog).toContainText('born: 1905 · places: Senica');
    await expect(dialog).toContainText('Why: Named on the back of a photo');
    await expect(dialog).toContainText('Suggested by: Claude');
    // A birth year that is only suggested is not shown as Anna's.
    await expect(dialog).not.toContainText('Anna (1989');
    // Anna cannot be her own father's parent: the conflict is shown and Confirm is disabled.
    const impossible = dialog.getByTestId('tree-suggestion').filter({ hasText: 'Add Peter (? - ?) (already in the tree) as child of Anna (? - ?)' });
    await expect(impossible.getByRole('alert')).toBeVisible();
    await expect(impossible.getByRole('button', { name: /^Confirm/ })).toBeDisabled();
    await page.screenshot({ path: test.info().outputPath(`tree-suggestions-${storageType}.png`) });

    await dialog.getByRole('button', { name: 'Confirm: Add Maria (1905 - ?) as parent of Peter (? - ?)', exact: true }).click();
    await expect(dialog.getByTestId('tree-suggestion')).toHaveCount(2);
    await dialog.getByRole('button', { name: 'Dismiss: Add Peter (? - ?) (already in the tree) as child of Anna (? - ?)', exact: true }).click();
    await expect(dialog.getByTestId('tree-suggestion')).toHaveCount(1);

    const result = await stored(page);
    const maria = result.tree.people.find(person => person.name === 'Maria');
    expect(maria).toMatchObject({ birthDate: '1905', locations: ['Senica'] });
    const peter = result.tree.people.find(person => person.name === 'Peter');
    expect(result.tree.families.find(family => family.childIds.includes(peter.id)).parentIds).toEqual([maria.id]);
    expect(result.suggestions.map(item => item.id)).toEqual(['s-dates']);
    expect(result.tree.people.find(person => person.name === 'Anna').birthDate).toBeUndefined();

    // Saving the tree in the app keeps the remaining suggestion.
    await page.reload();
    await page.getByRole('button', { name: 'Family tree', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Suggestions: 1', exact: true })).toBeVisible();
    expect((await stored(page)).suggestions).toHaveLength(1);
  });
}

for (const storageType of ['local', 'filesystem']) {
  test(`several generations are listed together and confirmed in one step (${storageType})`, async ({ page }) => {
    await seed(page, storageType);
    await page.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts');
      if (storageService.getSettings().storageType === 'filesystem') await storageService.restoreFileSystem();
      const peter = (await storageService.loadFamilyTree()).people.find(person => person.name === 'Peter');
      const relative = (id, personId, name, birthDate) => ({ id, kind: 'relative', personId, relation: 'child', name, newPersonId: `p-${id}`, details: { birthDate }, suggestedBy: 'Claude', createdAt: '2026-12-22T10:00:00.000Z' });
      await storageService.saveTreeSuggestions({ suggestions: [
        relative('son', peter.id, 'Michal', '1960'), relative('other', peter.id, 'Zuzana', '1964'),
        relative('grandson', 'p-son', 'Adam', '1985'), relative('great', 'p-grandson', 'Michal', '2015'),
        relative('niece', 'p-other', 'Lucia', '1990'),
      ] });
    });
    await page.reload();
    await page.getByRole('button', { name: 'Family tree', exact: true }).click();
    await page.getByRole('button', { name: 'Suggestions: 5', exact: true }).click();
    const rows = page.getByRole('dialog', { name: 'Suggested changes to the family tree', exact: true }).getByTestId('tree-suggestion');
    // Each generation follows the one it builds on, not the order of arrival.
    await expect(rows.locator('.ft-suggestion-title')).toHaveText([
      'Add Michal (1960 - ?) as child of Peter (? - ?)', 'Add Adam (1985 - ?) as child of Michal (1960 - ?)', 'Add Michal (2015 - ?) as child of Adam (1985 - ?)',
      'Add Zuzana (1964 - ?) as child of Peter (? - ?)', 'Add Lucia (1990 - ?) as child of Zuzana (1964 - ?)']);
    await expect(rows.nth(2)).toContainText('not the same person as Michal (1960 - ?)');
    await expect(rows.nth(1)).toContainText('Confirm first: Add Michal (1960 - ?) as child of Peter (? - ?)');
    await expect(rows.nth(1).getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
    await expect(rows.getByRole('alert')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath(`branch-${storageType}.png`) });

    await rows.nth(0).getByRole('button', { name: /^Confirm all 3:/ }).click();
    await expect(rows).toHaveCount(2);
    // Dismissing a person takes along what builds on them.
    await rows.nth(0).getByRole('button', { name: /^Dismiss all 2:/ }).click();
    await expect(rows).toHaveCount(0);

    const { tree, suggestions } = await stored(page);
    expect(suggestions).toEqual([]);
    expect(tree.people.map(person => [person.name, person.birthDate]).filter(([, born]) => born)).toEqual([['Michal', '1960'], ['Adam', '1985'], ['Michal', '2015']]);
    expect(tree.families.find(family => family.childIds.includes('p-great')).parentIds).toEqual(['p-grandson']);
    expect(tree.families.find(family => family.childIds.includes('p-grandson')).parentIds).toEqual(['p-son']);
  });
}

test('the Suggestions button stays hidden when nothing is waiting', async ({ page }) => {
  await seed(page, 'local');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.saveTreeSuggestions({ suggestions: [] });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Family tree', exact: true }).click();
  await expect(page.getByTestId('family-tree-canvas')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Suggestions/ })).toHaveCount(0);
});

test('a suggested caption is marked until confirmed, and editing it makes it the family\'s own', async ({ page }) => {
  await seed(page, 'local');
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).setChecked(false);
  await page.getByRole('img', { name: /Grandpa Paul/ }).first().click();
  const viewer = page.getByRole('dialog', { name: 'Photo viewer', exact: true });
  await expect(viewer.getByLabel('AI suggested', { exact: true })).toHaveCount(1);
  await viewer.getByRole('button', { name: 'Enhance / Edit', exact: true }).click();
  const details = editor(page);
  await expect(details.getByTestId('description-suggestion-note')).toHaveText('Suggested by: Claude. Why: Same house as the 1968 photos');
  await details.getByRole('button', { name: 'Confirm description', exact: true }).click();
  await expect(details.getByRole('button', { name: 'Confirm description', exact: true })).toHaveCount(0);
  await expect.poll(async () => (await stored(page)).photos[0].aiMetadata?.description).toBeUndefined();
  expect((await stored(page)).photos[0].description).toBe('Grandpa Paul in front of the new house, July 1968.');
});

test('editing a suggested caption clears the suggestion mark', async ({ page }) => {
  await seed(page, 'local');
  await page.getByRole('img', { name: /Grandpa Paul/ }).first().click();
  const details = editor(page);
  await details.getByRole('textbox', { name: 'Description', exact: true }).fill('Grandpa Paul at the new house.'); await details.getByRole('textbox', { name: 'Description', exact: true }).blur();
  await expect(details.getByRole('button', { name: 'Confirm description', exact: true })).toHaveCount(0);
  await expect.poll(async () => (await stored(page)).photos[0]).toMatchObject({ description: 'Grandpa Paul at the new house.' });
  expect((await stored(page)).photos[0].aiMetadata?.description).toBeUndefined();
});
