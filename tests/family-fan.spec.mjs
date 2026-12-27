import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import ts from 'typescript';
import { familyTreeWithCousins } from './family-tree-fixtures.mjs';

// The fan layout is pure TypeScript (type-only imports), so exercise it without a browser.
const source = ts.transpileModule(fs.readFileSync(new URL('../utils/familyFan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const { layoutFamilyFan, fitFanLabel, fanParents, fanLabel, fanFontSize } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const known = layout => layout.segments.filter(segment => segment.personId);
const byPerson = (layout, id) => layout.segments.find(segment => segment.personId === id);

const withoutHousehold = tree => ({ ...tree, families: tree.families.filter(family => !family.parentIds.includes(tree.rootId)) });
const spanOf = cell => cell.endAngle - cell.startAngle;

test('without a spouse and children the fan holds only direct ancestors, father left and mother right, in four lines', () => {
  const tree = withoutHousehold(familyTreeWithCousins());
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
  expect(layout.core.map(cell => cell.personId)).toEqual(['me']);
  expect(layout.core[0].center).toEqual({ x: 0, y: 0 });
});

test('children share the center, the couple surrounds them, and the ancestors of both follow in eight lines', () => {
  const layout = layoutFamilyFan(familyTreeWithCousins());
  expect(layout.core.map(cell => cell.personId)).toEqual(['kid', 'kid2']);
  expect(spanOf(layout.core[0])).toBeCloseTo(spanOf(layout.core[1]));
  expect(known(layout).map(segment => segment.personId).sort()).toEqual(['me', 'spouse', 'dad', 'mom', 'fil', 'mil', 'pgf', 'pgm', 'mgf', 'mgm', 'wpgf', 'wpgm', 'wmgf', 'wmgm'].sort());
  for (const hidden of ['sibling', 'uncle', 'wifesibling', 'kidspouse', 'grandchild']) expect(byPerson(layout, hidden)).toBeUndefined();
  expect(byPerson(layout, 'me').center.x).toBeLessThan(0); expect(byPerson(layout, 'spouse').center.x).toBeGreaterThan(0);
  expect(['pgf', 'pgm', 'mgf', 'mgm', 'wpgf', 'wpgm', 'wmgf', 'wmgm'].map(id => byPerson(layout, id).lineage)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  // Rings follow each other outward without touching the center, and each side stays with its own person.
  expect(byPerson(layout, 'me').innerRadius).toBeGreaterThan(layout.centerRadius);
  expect(byPerson(layout, 'dad').innerRadius).toBeGreaterThan(byPerson(layout, 'me').outerRadius);
  for (const [person, father, mother] of [['me', 'dad', 'mom'], ['spouse', 'fil', 'mil']]) {
    expect(byPerson(layout, father).startAngle).toBeCloseTo(byPerson(layout, person).startAngle);
    expect(byPerson(layout, mother).endAngle).toBeCloseTo(byPerson(layout, person).endAngle);
  }
  for (const generation of [0, 1, 2, 3]) {
    const ring = layout.segments.filter(segment => segment.generation === generation);
    expect(ring.reduce((sum, segment) => sum + spanOf(segment), 0)).toBeCloseTo(Math.PI * 2);
  }
  // Unknown parents can be added on the spouse's side too.
  expect(layout.segments.filter(segment => !segment.personId).map(stub => stub.childId)).toContain('wmgm');
});

test('a couple without children shares the center, and a parent without a partner surrounds the children', () => {
  const tree = familyTreeWithCousins();
  const household = (parentIds, childIds) => ({ ...tree, families: tree.families.map(family => family.id === 'us' ? { ...family, parentIds, childIds } : family) });
  const couple = layoutFamilyFan(household(['spouse', 'me'], []));
  expect(couple.core.map(cell => cell.personId)).toEqual(['me', 'spouse']); // the starting person is always on the left
  expect(couple.segments.some(segment => segment.generation === 0)).toBe(false);
  expect(couple.core[0].center.x).toBeLessThan(0);
  expect(byPerson(couple, 'dad').startAngle).toBeCloseTo(couple.core[0].startAngle);
  expect(byPerson(couple, 'wmgf')).toBeDefined();
  const single = layoutFamilyFan(household(['me'], ['kid']));
  expect(single.core.map(cell => cell.personId)).toEqual(['kid']);
  expect(spanOf(byPerson(single, 'me'))).toBeCloseTo(Math.PI * 2);
  expect(byPerson(single, 'spouse')).toBeUndefined();
});

test('neither side gets less than a third, however many ancestors the other has', () => {
  const tree = familyTreeWithCousins();
  const lonely = { ...tree, families: tree.families.filter(family => !['theirs', 'her-paternal', 'her-maternal'].includes(family.id)) };
  let layout = layoutFamilyFan(lonely);
  expect(spanOf(byPerson(layout, 'spouse'))).toBeCloseTo(Math.PI * 2 / 3);
  expect(byPerson(layout, 'spouse').center.x).toBeGreaterThan(0);
  expect(layout.segments.filter(segment => segment.childId === 'spouse' && !segment.personId)).toHaveLength(2);
  layout = layoutFamilyFan({ ...lonely, rootId: 'spouse' });
  expect(spanOf(byPerson(layout, 'spouse'))).toBeCloseTo(Math.PI * 2 / 3);
});

test('every child of a large family keeps a cell, oldest first when all birth years are known', () => {
  const kids = Array.from({ length: 9 }, (_, index) => ({ id: `k${index}`, name: `k${index}`, birthDate: String(2010 - index) }));
  const tree = { rootId: 'me', people: [{ id: 'me', name: 'me' }, ...kids], families: [{ id: 'us', parentIds: ['me'], childIds: kids.map(kid => kid.id) }] };
  const layout = layoutFamilyFan(tree);
  expect(layout.core.map(cell => cell.personId)).toEqual(kids.map(kid => kid.id).reverse());
  for (const cell of layout.core) {
    expect(spanOf(cell)).toBeCloseTo(Math.PI * 2 / 9);
    expect(Math.hypot(cell.center.x, cell.center.y)).toBeLessThan(layout.centerRadius);
  }
  kids[3].birthDate = undefined;
  expect(layoutFamilyFan(tree).core.map(cell => cell.personId)).toEqual(kids.map(kid => kid.id));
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
  const looped = layoutFamilyFan(loop);
  expect([looped.core.map(cell => cell.personId), known(looped).map(segment => segment.personId)]).toEqual([['b'], ['a']]);
  // Cousins who married: the shared ancestors appear on both sides.
  const shared = { rootId: 'me', people: ['me', 'dad', 'mom', 'p1', 'p2', 'g1', 'g2'].map(id => ({ id, name: id })), families: [
    { id: 'a', parentIds: ['dad', 'mom'], childIds: ['me'] }, { id: 'b', parentIds: ['p1'], childIds: ['dad'] }, { id: 'c', parentIds: ['p2'], childIds: ['mom'] },
    { id: 'd', parentIds: ['g1', 'g2'], childIds: ['p1', 'p2'] },
  ] };
  expect(layoutFamilyFan(shared).segments.filter(segment => segment.personId === 'g1')).toHaveLength(2);
  expect(fanParents({ ...shared, people: shared.people.map(person => person.id === 'mom' ? { ...person, relationshipGender: 'male' } : person) })('me')).toEqual(['mom', 'dad']);
});

// Complete ancestry of one person: 2 parents, 4 grandparents, … so the outer cells are as narrow as they get.
const fullAncestry = depth => {
  const tree = { rootId: 'r', people: [{ id: 'r', name: 'r' }], families: [] };
  const grow = (id, left) => { if (!left) return; for (const side of ['0', '1']) tree.people.push({ id: id + side, name: id + side }); tree.families.push({ id: `f${id}`, parentIds: [`${id}0`, `${id}1`], childIds: [id] }); grow(`${id}0`, left - 1); grow(`${id}1`, left - 1); };
  grow('r', depth);
  return tree;
};

test('letters get smaller ring by ring, and names of usual length stay whole far out', () => {
  for (let generation = 1; generation < 12; generation++) expect(fanFontSize(generation + 1)).toBeLessThan(fanFontSize(generation));
  const rings = layoutFamilyFan(fullAncestry(8)).segments.filter(segment => segment.personId);
  let previous = Infinity;
  for (let generation = 1; generation <= 8; generation++) {
    const segment = rings.find(candidate => candidate.generation === generation);
    for (const name of ['Ján Hyža', 'Rozália Fijalová', 'Kristína Šullová', 'Bernardína Rešetková']) {
      const label = fanLabel(segment, name, '(1857 - 1928)');
      expect(label.lines.filter(line => !line.years).map(line => line.text).join(' '), `${name}, ring ${generation}`).toBe(name);
      expect(label.size).toBeLessThanOrEqual(fanFontSize(generation));
    }
    const { size } = fanLabel(segment, 'Kristína Šullová', '(1857 - 1928)');
    expect(size).toBeLessThanOrEqual(previous);
    previous = size;
  }
});

test('a label stays inside its cell, and only a name with no room at all is shortened or left out', () => {
  const cell = (generation, arc, thickness = 44) => ({ generation, innerRadius: 600, outerRadius: 600 + thickness, startAngle: 1, endAngle: 1 + arc / (600 + thickness / 2) });
  for (const arc of [6, 9, 14, 25, 60, 200]) {
    const label = fanLabel(cell(8, arc), 'Alžbeta Skřivánková', '(1801 - 1870)');
    const [along, across] = label.radial ? [44, arc] : [arc, 44];
    const names = label.lines.filter(line => !line.years);
    expect(Math.max(...names.map(line => line.text.length)) * label.size * 0.45).toBeLessThanOrEqual(along);
    expect(names.length * label.size).toBeLessThanOrEqual(across);
  }
  expect(fanLabel(cell(8, 14), 'Maximiliána Konštantína Podhradská-Skřivánková z Nového Mesta', '').lines.at(-1).text).toMatch(/…$/);
  expect(fanLabel(cell(8, 2), 'Ján Hyža', '')).toBeNull();
});

test('labels shorten to fit', () => {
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

test('the toolbar switches between tree and fan; the fan shows the household and the ancestors of both', async ({ page }) => {
  await seed(page);
  const canvas = page.getByTestId('family-tree-canvas');
  await expect(canvas.getByRole('button', { name: 'Select Oliver Taylor', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Fan chart', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fan chart', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('family-fan')).toBeVisible();
  for (const name of ['Alex Taylor', 'Daniel Taylor', 'Sarah Taylor', 'George Taylor', 'Alice Taylor', 'James Reed', 'Margaret Reed', 'Jamie Morgan', 'Leo Taylor', 'Isla Taylor', 'David Morgan', 'Jane Smith'])
    await expect(canvas.getByRole('button', { name: `Select ${name}`, exact: true })).toHaveCount(1);
  for (const name of ['Oliver Taylor', 'Henry Taylor', 'Sam Taylor', 'Mia Morgan', 'Chloe Brown', 'Ava Taylor'])
    await expect(canvas.getByRole('button', { name: `Select ${name}`, exact: true })).toHaveCount(0);
  await expect(page.getByTestId('fan-legend')).toContainText('Taylor');
  await expect(page.getByTestId('fan-legend')).toContainText('Reed');
  await expect(page.getByTestId('fan-legend').getByRole('listitem')).toHaveCount(8);
  await expect(page.getByTestId('fan-legend')).toContainText('Smith');
  const legendBox = await page.getByTestId('fan-legend').boundingBox(), hintBox = await page.locator('#tree-canvas-hint').boundingBox();
  expect(legendBox.y + legendBox.height).toBeLessThanOrEqual(hintBox.y);
  // The whole wheel fits on screen.
  const wheel = await page.getByTestId('family-fan').boundingBox(), area = await canvas.boundingBox();
  expect(wheel.width).toBeLessThanOrEqual(area.width + 1); expect(wheel.height).toBeLessThanOrEqual(area.height + 1);

  // Selecting a cell opens the same details as the tree.
  await canvas.getByRole('button', { name: 'Select George Taylor', exact: true }).click();
  await expect(page.locator('#family-tree-details h2')).toHaveText('George Taylor (? - ?)');
  await expect(canvas.getByRole('button', { name: 'Select George Taylor', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // A "?" slot adds a parent to the person it belongs to.
  await canvas.getByRole('button', { name: 'Add parent of James Reed' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add parent' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('James Reed');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(canvas.getByRole('button', { name: 'Add parent of Jane Smith' })).toHaveCount(2);

  // A child in the center opens like anyone else.
  await canvas.getByRole('button', { name: 'Select Leo Taylor', exact: true }).click();
  await expect(page.locator('#family-tree-details h2')).toHaveText('Leo Taylor (? - ?)');

  // The choice is remembered; switching back shows the full tree again.
  await page.reload();
  await page.getByRole('button', { name: 'Family tree', exact: true }).click();
  await expect(page.getByTestId('family-fan')).toBeVisible();
  await page.getByRole('button', { name: 'Tree', exact: true }).click();
  await expect(page.getByTestId('family-fan')).toHaveCount(0);
  await expect(canvas.getByRole('button', { name: 'Select Oliver Taylor', exact: true })).toHaveCount(1);
});

test('the legend names a line by its surname, not by "st."', async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const tree = await storageService.loadFamilyTree();
    tree.people.find(person => person.id === 'wpgf').name = 'John Morgan st.';
    await storageService.saveFamilyTree(tree);
  });
  await page.reload();
  await page.getByRole('button', { name: 'Family tree', exact: true }).click();
  await page.getByRole('button', { name: 'Fan chart', exact: true }).click();
  await expect(page.getByTestId('fan-legend').getByRole('listitem').nth(4)).toHaveText('Morgan');
});

test('the fan zooms in far enough to read the outer rings; the tree keeps its limit', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'Fan chart', exact: true }).click();
  const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
  for (let step = 0; step < 25 && await zoomIn.isEnabled(); step++) await zoomIn.click();
  await expect(page.getByTestId('tree-zoom')).toHaveText('600%');
  await page.getByRole('button', { name: 'Tree', exact: true }).click();
  await expect(page.getByTestId('tree-zoom')).toHaveText('200%');
});

test('the fan chart works in Slovak and with a pointer drag that does not select', async ({ page }) => {
  await seed(page, 'sk');
  await page.getByRole('button', { name: 'Vejár', exact: true }).click();
  await expect(page.getByTestId('family-fan')).toBeVisible();
  await expect(page.getByText('V strede sú deti', { exact: false })).toBeAttached();
  const cell = page.locator('.ft-fan-seg[data-person-id="dad"]');
  const box = await cell.boundingBox();
  const before = await page.getByTestId('family-fan').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 30, { steps: 6 }); await page.mouse.up();
  const after = await page.getByTestId('family-fan').boundingBox();
  expect(after.x - before.x).toBeGreaterThan(60);
  await expect(page.locator('#family-tree-details.ft-details-open')).toHaveCount(0);
});
