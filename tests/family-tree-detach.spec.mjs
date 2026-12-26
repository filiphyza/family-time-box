import { test, expect } from '@playwright/test';

const PEOPLE = { me: 'Anna', dad: 'Boris', mum: 'Cyrila', brother: 'Dušan', kid: 'Emil', stranger: 'Filip' };
const TREE = {
  rootId: 'me', people: Object.entries(PEOPLE).map(([id, name]) => ({ id, name })),
  families: [{ id: 'parents', parentIds: ['dad', 'mum'], childIds: ['me', 'brother'] }, { id: 'own', parentIds: ['me'], childIds: ['kid'] }],
};
const seed = async (page, language = 'en') => {
  await page.goto('/');
  await page.evaluate(async ({ TREE, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    await storageService.saveFamilyTree(TREE);
  }, { TREE, language });
  await page.reload();
  await page.getByRole('button', { name: language === 'sk' ? 'Rodokmeň' : 'Family tree', exact: true }).first().click();
};
/** The saved families, as "Boris+Cyrila: Anna, Dušan". */
const families = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  const { people, families } = await storageService.loadFamilyTree();
  const names = ids => ids.map(id => people.find(person => person.id === id).name).sort();
  return families.map(family => `${names(family.parentIds).join('+')}: ${names(family.childIds).join(', ')}`).sort();
});
const select = async (page, name) => {
  await page.getByRole('button', { name: 'Fit tree', exact: true }).click();
  await page.getByRole('button', { name: `Select ${name}`, exact: true }).click();
  return page.locator('#family-tree-details');
};
const detach = (scope, name) => scope.getByRole('button', { name: `Detach ${name} (? - ?)`, exact: true });
const dialogOf = page => page.getByRole('dialog', { name: 'Detach relatives', exact: true });
const add = async (page, details, action, name) => {
  await details.getByRole('button', { name: action, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: action, exact: true });
  await dialog.getByRole('combobox', { name: 'Person name', exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add person', exact: true }).click();
};

test('a child is detached from both parents and attached again', async ({ page }) => {
  await seed(page);
  const details = await select(page, 'Anna');
  await detach(details, 'Boris').click();
  const dialog = dialogOf(page);
  const confirm = dialog.getByRole('button', { name: 'Detach', exact: true });
  await expect(confirm).toBeDisabled(); // the user says what is wrong
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(detach(details, 'Boris')).toBeFocused();
  expect(await families(page)).toEqual(['Anna: Emil', 'Boris+Cyrila: Anna, Dušan']);

  await detach(details, 'Boris').click();
  await dialog.getByRole('radio', { name: /^Anna .* is not a child of Boris .* & Cyrila/ }).check();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(details).toContainText('No parents added yet');
  await expect(details.getByRole('heading', { name: 'Anna (? - ?)' })).toBeVisible();
  expect(await families(page)).toEqual(['Anna: Emil', 'Boris+Cyrila: Dušan']);
  await expect(page.getByRole('button', { name: 'Select Boris', exact: true })).toBeVisible(); // nobody is lost

  await add(page, details, 'Add parent', 'Cyrila');
  await expect.poll(() => families(page)).toEqual(['Anna: Emil', 'Boris+Cyrila: Anna, Dušan']);
});

test('a wrong parent is detached and the children stay with the other one', async ({ page }) => {
  await seed(page);
  let details = await select(page, 'Boris');
  await detach(details, 'Anna').click(); // from the parent's side the same two answers are offered
  await dialogOf(page).getByRole('radio', { name: /^Boris .* is not a parent of Anna .*, Dušan/ }).check();
  await dialogOf(page).getByRole('button', { name: 'Detach', exact: true }).click();
  await expect(dialogOf(page)).toHaveCount(0);
  expect(await families(page)).toEqual(['Anna: Emil', 'Cyrila: Anna, Dušan']);
  details = await select(page, 'Dušan');
  await add(page, details, 'Add parent', 'Filip'); // the right father takes his place
  await expect.poll(() => families(page)).toEqual(['Anna: Emil', 'Cyrila+Filip: Anna, Dušan']);
});

test('a child of one parent is detached, and attached again from the parent', async ({ page }) => {
  await seed(page);
  const details = await select(page, 'Anna');
  await detach(details, 'Emil').click();
  await expect(dialogOf(page).getByRole('radio')).toHaveCount(0);
  await expect(dialogOf(page)).toContainText('Emil (? - ?) will no longer be a child of Anna (? - ?).');
  await dialogOf(page).getByRole('button', { name: 'Detach', exact: true }).click();
  await expect(details).toContainText('No children added yet');
  expect(await families(page)).toEqual(['Boris+Cyrila: Anna, Dušan']);
  await add(page, details, 'Add child', 'Dušan');
  await expect(page.getByRole('dialog', { name: 'Add child' }).getByRole('alert')).toBeVisible(); // has other parents
  await page.keyboard.press('Escape');
  await add(page, details, 'Add child', 'Emil');
  await expect.poll(() => families(page)).toEqual(['Anna: Emil', 'Boris+Cyrila: Anna, Dušan']);
});

test('a second parent who has children of their own is added from the child, once the user agrees to share them', async ({ page }) => {
  await seed(page);
  let details = await select(page, 'Boris'); // Boris goes, and gets a child of his own
  await detach(details, 'Anna').click();
  await dialogOf(page).getByRole('radio', { name: /^Boris/ }).check();
  await dialogOf(page).getByRole('button', { name: 'Detach', exact: true }).click();
  await expect(dialogOf(page)).toHaveCount(0);
  await add(page, details, 'Add child', 'Filip');
  await expect.poll(() => families(page)).toEqual(['Anna: Emil', 'Boris: Filip', 'Cyrila: Anna, Dušan']);

  details = await select(page, 'Anna');
  await add(page, details, 'Add parent', 'Boris');
  const dialog = page.getByRole('dialog', { name: 'Add parent', exact: true });
  await expect(dialog.getByRole('status')).toContainText('children of both: Anna (? - ?), Dušan (? - ?), Filip (? - ?).');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await families(page)).toEqual(['Anna: Emil', 'Boris: Filip', 'Cyrila: Anna, Dušan']);
  await add(page, details, 'Add parent', 'Boris');
  await dialog.getByRole('button', { name: 'Yes, they are children of both', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => families(page)).toEqual(['Anna: Emil', 'Boris+Cyrila: Anna, Dušan, Filip']);
});

test('joining two parents: partners, other devices, and what cannot be stored', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { addFamilyMember } = await import('/utils/familyTree.ts');
    const { treeEdit, applyTreeEdit, treeEditSummary } = await import('/utils/treeChanges.ts');
    const tree = (...families) => ({ rootId: 'c', people: ['c', 'a', 'b', 'x', 'k', 'm'].map(id => ({ id, name: id.toUpperCase() })), families: families.map(([parents, children]) => ({ id: parents, parentIds: [...parents], childIds: [...children] })) });
    const show = value => value.families.map(family => `${[...family.parentIds].sort().join('')}: ${[...family.childIds].sort().join('')}`).sort();
    const attempt = action => { try { return show(action()); } catch (error) { return error.code; } };
    const apart = tree(['a', 'c'], ['b', 'k']);
    const parent = (from, share) => addFamilyMember(from, 'B', { type: 'parent', personId: 'c' }, { personId: 'b', shareChildren: share });
    const edit = treeEdit(apart, parent(apart, true)), { linked, detached } = treeEditSummary(edit);
    return {
      asks: attempt(() => parent(apart)), joined: attempt(() => parent(apart, true)),
      spouse: attempt(() => addFamilyMember(apart, 'B', { type: 'spouse', personId: 'a' }, { personId: 'b', shareChildren: true })),
      partner: attempt(() => parent(tree(['a', 'c'], ['bx', 'k']), true)),
      generations: attempt(() => parent(tree(['a', 'c'], ['b', 'k'], ['k', 'a']), true)),
      merged: attempt(() => applyTreeEdit(tree(['a', 'cm'], ['b', 'k']), edit)), twice: attempt(() => applyTreeEdit(applyTreeEdit(apart, edit), edit)),
      moreChildrenElsewhere: attempt(() => applyTreeEdit(tree(['a', 'c'], ['b', 'km']), edit)), detached, linked: linked.length,
    };
  });
  expect(result).toEqual({
    asks: 'sharedChildren', joined: ['ab: ck'], spouse: ['ab: ck'], partner: 'parentHasPartner', generations: expect.stringMatching(/cycle|generationConflict/),
    merged: ['ab: ckm'], twice: ['ab: ck'], moreChildrenElsewhere: 'changedElsewhere', detached: [], linked: 1,
  });
});

test('a failed save says so and changes nothing', async ({ page }) => {
  await seed(page);
  const details = await select(page, 'Anna');
  await detach(details, 'Emil').click();
  await page.evaluate(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('Test denied', 'QuotaExceededError'); }; });
  await dialogOf(page).getByRole('button', { name: 'Detach', exact: true }).click();
  await expect(dialogOf(page).getByRole('alert')).toContainText('could not be saved');
  await dialogOf(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(detach(details, 'Emil')).toBeVisible();
  expect(await families(page)).toEqual(['Anna: Emil', 'Boris+Cyrila: Anna, Dušan']);
});

test('detaching joins what another device did meanwhile, and a lost one is named', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async TREE => {
    const { detachFamilyMember, addFamilyMember } = await import('/utils/familyTree.ts');
    const { treeEdit, applyTreeEdit, treeEditSummary } = await import('/utils/treeChanges.ts');
    const show = tree => tree.families.map(family => `${family.parentIds.join('+')}: ${family.childIds.join(',')}`).sort();
    const code = action => { try { action(); return 'accepted'; } catch (error) { return error.code; } };
    const elsewhere = addFamilyMember(TREE, 'Gita', { type: 'child', familyId: 'parents' }, { newId: 'sister' });
    const child = treeEdit(TREE, detachFamilyMember(TREE, 'parents', 'me')), parent = treeEdit(TREE, detachFamilyMember(TREE, 'parents', 'dad')), only = treeEdit(TREE, detachFamilyMember(TREE, 'own', 'kid'));
    const once = applyTreeEdit(elsewhere, child);
    return {
      child: show(once), twice: show(applyTreeEdit(once, child)), parent: show(applyTreeEdit(elsewhere, parent)), only: show(applyTreeEdit(elsewhere, only)),
      people: once.people.length, summaries: [child, parent, only].map(edit => { const { linked, detached } = treeEditSummary(edit); return { linked, detached }; }),
      errors: [code(() => detachFamilyMember(TREE, 'gone', 'me')), code(() => detachFamilyMember(TREE, 'own', 'dad'))],
    };
  }, TREE);
  expect(result).toEqual({
    child: ['dad+mum: brother,sister', 'me: kid'], twice: ['dad+mum: brother,sister', 'me: kid'],
    parent: ['me: kid', 'mum: me,brother,sister'], only: ['dad+mum: me,brother,sister'], people: 7,
    summaries: [
      { linked: [], detached: ['Anna (? - ?) – Boris (? - ?) + Cyrila (? - ?)'] },
      { linked: [], detached: ['Boris (? - ?) – Anna (? - ?) + Dušan (? - ?)'] },
      { linked: [], detached: ['Emil (? - ?)'] },
    ],
    errors: ['invalidTarget', 'invalidTarget'],
  });
});

test('on a phone the detach button is large enough and the dialog fits, in Slovak', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await seed(page, 'sk');
  await page.getByRole('button', { name: 'Vybrať Anna', exact: true }).click();
  const button = page.getByRole('button', { name: 'Odpojiť: Boris (? - ?)', exact: true });
  await button.scrollIntoViewIfNeeded();
  const size = await button.boundingBox();
  expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44);
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Odpojiť príbuzných', exact: true });
  await expect(dialog.getByRole('radio')).toHaveCount(2);
  const box = await dialog.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375); expect(box.y + box.height).toBeLessThanOrEqual(667);
});
