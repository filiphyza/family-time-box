import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import ts from 'typescript';
import { familyTreeWithCousins } from './family-tree-fixtures.mjs';

// The fan layout is pure TypeScript (type-only imports), so exercise it without a browser.
const source = ts.transpileModule(fs.readFileSync(new URL('../utils/familyFan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const { layoutFamilyFan, fanYears, fitFanLabel, fanParents } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const known = layout => layout.segments.filter(segment => segment.personId);
const byPerson = (layout, id) => layout.segments.find(segment => segment.personId === id);

test('the fan holds only direct ancestors, father left and mother right, with grandparents in four lines', () => {
  const tree = familyTreeWithCousins();
  const layout = layoutFamilyFan(tree);
  expect(known(layout).map(segment => segment.personId).sort()).toEqual(['dad', 'mgf', 'mgm', 'mom', 'pgf', 'pgm'].sort());
  for (const hidden of ['spouse', 'sibling', 'uncle', 'cousin', 'kid', 'fil', 'wpgf']) expect(byPerson(layout, hidden)).toBeUndefined();
  const dad = byPerson(layout, 'dad'), mom = byPerson(layout, 'mom');
  expect(dad.center.x).toBeLessThan(0); expect(mom.center.x).toBeGreaterThan(0);
  expect([dad.lineage, mom.lineage]).toEqual(['paternal', 'maternal']);
  expect(['pgf', 'pgm', 'mgf', 'mgm'].map(id => byPerson(layout, id).lineage)).toEqual([0, 1, 2, 3]);
  // The whole circle is used and cells of one ring never overlap.
  for (const generation of [1, 2, 3]) {
    const ring = layout.segments.filter(segment => segment.generation === generation).sort((a, b) => a.startAngle - b.startAngle);
    expect(ring[0].startAngle).toBeCloseTo(Math.PI);
    expect(ring.at(-1).endAngle).toBeCloseTo(Math.PI * 3);
    for (let index = 1; index < ring.length; index++) expect(ring[index].startAngle).toBeCloseTo(ring[index - 1].endAngle);
  }
  // Unknown great-grandparents are "?" slots that know whose parents they are.
  const stubs = layout.segments.filter(segment => !segment.personId);
  expect(stubs.length).toBe(8);
  expect(new Set(stubs.map(stub => stub.childId))).toEqual(new Set(['pgf', 'pgm', 'mgf', 'mgm']));
  expect(layoutFamilyFan(tree)).toEqual(layout);
});

test('richer lines get more room, missing parents keep a slot, and loops or shared ancestors are safe', () => {
  const tree = { rootId: 'me', people: ['me', 'dad', 'mom', 'g1', 'g2', 'gg1', 'gg2'].map(id => ({ id, name: id })), families: [
    { id: 'a', parentIds: ['dad', 'mom'], childIds: ['me'] },
    { id: 'b', parentIds: ['g1', 'g2'], childIds: ['dad'] },
    { id: 'c', parentIds: ['gg1', 'gg2'], childIds: ['g1'] },
  ] };
  let layout = layoutFamilyFan(tree);
  const span = id => { const segment = byPerson(layout, id); return segment.endAngle - segment.startAngle; };
  expect(span('dad')).toBeGreaterThan(span('mom') * 2);
  // Only the mother is known: the father's place is a slot on the left.
  layout = layoutFamilyFan({ rootId: 'me', people: [{ id: 'me', name: 'me' }, { id: 'mom', name: 'mom', relationshipGender: 'female' }], families: [{ id: 'a', parentIds: ['mom'], childIds: ['me'] }] });
  expect(byPerson(layout, 'mom').center.x).toBeGreaterThan(0);
  expect(layout.segments.find(segment => segment.generation === 1 && !segment.personId).center.x).toBeLessThan(0);
  // A loop in broken data stops instead of recursing forever.
  const loop = { rootId: 'a', people: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }], families: [{ id: 'x', parentIds: ['b'], childIds: ['a'] }, { id: 'y', parentIds: ['a'], childIds: ['b'] }] };
  expect(known(layoutFamilyFan(loop)).map(segment => segment.personId)).toEqual(['b']);
  // Cousins who married: the shared ancestors appear on both sides.
  const shared = { rootId: 'me', people: ['me', 'dad', 'mom', 'p1', 'p2', 'g1', 'g2'].map(id => ({ id, name: id })), families: [
    { id: 'a', parentIds: ['dad', 'mom'], childIds: ['me'] }, { id: 'b', parentIds: ['p1'], childIds: ['dad'] }, { id: 'c', parentIds: ['p2'], childIds: ['mom'] },
    { id: 'd', parentIds: ['g1', 'g2'], childIds: ['p1', 'p2'] },
  ] };
  expect(layoutFamilyFan(shared).segments.filter(segment => segment.personId === 'g1')).toHaveLength(2);
  expect(fanParents({ ...shared, people: shared.people.map(person => person.id === 'mom' ? { ...person, relationshipGender: 'male' } : person) })('me')).toEqual(['mom', 'dad']);
});

test('labels show years only and shorten to fit', () => {
  expect(fanYears('1890-03-02', '1962', 'en')).toBe('1890–1962');
  expect(fanYears('1989', undefined, 'sk')).toBe('nar. 1989');
  expect(fanYears(undefined, '1944-02', 'en')).toBe('† 1944');
  expect(fanYears('--05', undefined, 'en')).toBe('');
  expect(fitFanLabel('Bartholomew Longname', 60, 12)).toMatch(/…$/);
  expect(fitFanLabel('Ann', 60, 12)).toBe('Ann');
  expect(fitFanLabel('Ann', 5, 12)).toBe('');
});

async function seed(page, language = 'en') {
  await page.goto('/');
  await page.evaluate(async ({ tree, language }) => {
    localStorage.removeItem('ftb-tree-view');
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    await storageService.saveFamilyTree(tree);
  }, { tree: familyTreeWithCousins(), language });
  await page.reload();
  await page.getByRole('button', { name: language === 'sk' ? 'Rodokmeň' : 'Family tree', exact: true }).click();
  await expect(page.getByTestId('family-tree-canvas')).toBeVisible();
}

test('the toolbar switches between tree and fan; the fan hides everyone but direct ancestors', async ({ page }) => {
  await seed(page);
  const canvas = page.getByTestId('family-tree-canvas');
  await expect(canvas.getByRole('button', { name: 'Select Oliver Taylor', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Fan chart', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fan chart', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('family-fan')).toBeVisible();
  for (const name of ['Alex Taylor', 'Daniel Taylor', 'Sarah Taylor', 'George Taylor', 'Alice Taylor', 'James Reed', 'Margaret Reed'])
    await expect(canvas.getByRole('button', { name: `Select ${name}`, exact: true })).toHaveCount(1);
  for (const name of ['Oliver Taylor', 'Jamie Morgan', 'Henry Taylor', 'Leo Taylor', 'Sam Taylor', 'David Morgan'])
    await expect(canvas.getByRole('button', { name: `Select ${name}`, exact: true })).toHaveCount(0);
  await expect(page.getByTestId('fan-legend')).toContainText('Taylor');
  await expect(page.getByTestId('fan-legend')).toContainText('Reed');
  // The whole wheel fits on screen.
  const wheel = await page.getByTestId('family-fan').boundingBox(), area = await canvas.boundingBox();
  expect(wheel.width).toBeLessThanOrEqual(area.width + 1); expect(wheel.height).toBeLessThanOrEqual(area.height + 1);

  // Selecting a cell opens the same details as the tree.
  await canvas.getByRole('button', { name: 'Select George Taylor', exact: true }).click();
  await expect(page.locator('#family-tree-details h2')).toHaveText('George Taylor');
  await expect(canvas.getByRole('button', { name: 'Select George Taylor', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // A "?" slot adds a parent to the person it belongs to.
  await canvas.getByRole('button', { name: 'Add parent of James Reed' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add parent' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('James Reed');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // The choice is remembered; switching back shows the full tree again.
  await page.reload();
  await page.getByRole('button', { name: 'Family tree', exact: true }).click();
  await expect(page.getByTestId('family-fan')).toBeVisible();
  await page.getByRole('button', { name: 'Tree', exact: true }).click();
  await expect(page.getByTestId('family-fan')).toHaveCount(0);
  await expect(canvas.getByRole('button', { name: 'Select Oliver Taylor', exact: true })).toHaveCount(1);
});

test('the fan chart works in Slovak and with a pointer drag that does not select', async ({ page }) => {
  await seed(page, 'sk');
  await page.getByRole('button', { name: 'Vejár', exact: true }).click();
  await expect(page.getByTestId('family-fan')).toBeVisible();
  await expect(page.getByText('Zobrazení sú len priami predkovia', { exact: false })).toBeAttached();
  const cell = page.locator('.ft-fan-seg[data-person-id="dad"]');
  const box = await cell.boundingBox();
  const before = await page.getByTestId('family-fan').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 30, { steps: 6 }); await page.mouse.up();
  const after = await page.getByTestId('family-fan').boundingBox();
  expect(after.x - before.x).toBeGreaterThan(60);
  await expect(page.locator('#family-tree-details.ft-details-open')).toHaveCount(0);
});
