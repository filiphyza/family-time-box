import { test, expect } from '@playwright/test';
import { addressOf, archive, openCloudApp, photo as cloudPhoto, TREE } from './cloud-app.mjs';
import { PART, paintPhoto, savePainted } from './painted-photos.mjs';

const WHOLE = { x: 0, y: 0, width: 100, height: 100 };
const dialog = page => page.getByRole('dialog', { name: 'Same picture?', exact: true });
const joining = page => page.getByRole('dialog', { name: 'Make one photo of two', exact: true });
const button = (within, name) => within.getByRole('button', { name, exact: true });
const editorOf = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const scans = page => editorOf(page).getByRole('region', { name: 'Scans', exact: true });
const question = page => page.locator('dialog[open]');
const tile = (page, id) => page.locator(`[data-photo="${id}"]:visible`);
const stored = page => page.evaluate(async () => Object.fromEntries((await (await import('/services/storageService.ts')).storageService.loadPhotos()).map(photo => [photo.id, photo])));
const middle = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });
const near = (point, expected) => { expect(Math.abs(point.x - expected.x)).toBeLessThan(1.5); expect(Math.abs(point.y - expected.y)).toBeLessThan(1.5); };
const tag = (id, name, point, more = {}) => ({ id, name, x: point.x, y: point.y, ...more });

/** Puts prints that were scanned more than once in the archive of this browser. The first scan of a print shows all of it, the others a part. `changes`: details by photo id, or a function of the painted faces. `stained`: scans that are so damaged that nobody can be sure what they show. */
const start = async (page, { prints = [['a', 'b']], changes = {}, stained = [], language = 'en', matches, address = '?page=photos&edit&duplicates', tree, folder = false } = {}) => {
  await page.goto('/');
  const photos = [], faces = {};
  for (const [seed, ids] of prints.entries()) for (const [index, id] of ids.entries()) {
    const painted = await paintPhoto(page, { seed: 5 + seed, size: index ? 700 : 900, part: index ? PART : WHOLE, stain: stained.includes(id) ? 20 : 0 });
    faces[id] = painted.faces;
    photos.push({ id, fileName: `${id}.png`, originalUrl: painted.url, uploadDate: photos.length + 1, description: 'Garden' });
  }
  const details = typeof changes === 'function' ? changes(faces) : changes;
  const found = matches ?? Object.fromEntries(prints.map(([first, ...others], index) => [first, Object.fromEntries(others.map((id, position) => [id, 0.9 - index / 10 - position / 100]))]));
  await savePainted(page, photos.map(photo => ({ ...photo, ...details[photo.id] })), found, language, folder);
  if (tree) await page.evaluate(async tree => (await import('/services/storageService.ts')).storageService.saveFamilyTree(tree), typeof tree === 'function' ? tree(faces) : tree);
  await page.goto(`/${address}`);
  return faces;
};
const startJoining = async page => { await button(dialog(page), 'Same picture').click(); await expect(joining(page)).toContainText(/900 × 620/); await expect(joining(page)).toContainText(/700 × \d+/); };
const join = async page => { await startJoining(page); await button(joining(page), 'Join photos').click(); };
/** The next pair is there before the joining has ended. */
const allSaved = page => expect(dialog(page)).not.toContainText('Joining');
/** Makes one method of the open archive fail once. */
const failOnce = (page, step) => page.evaluate(async step => {
  const { storageService: { adapter } } = await import('/services/storageService.ts'), original = adapter[step];
  adapter[step] = async () => { adapter[step] = original; throw new Error('Test failure'); };
}, step);
/** Another device saves something in a photo. */
const elsewhere = (page, id, details) => page.evaluate(async ({ id, details }) => {
  const { storageService: { adapter } } = await import('/services/storageService.ts'), known = (await adapter.loadPhotos()).find(photo => photo.id === id);
  await adapter.savePhoto({ ...known, ...details }, false, known);
}, { id, details });

test.describe('joining', () => {
  test('only what differs is asked', async ({ page }) => {
    const same = { location: 'Nitra', dateOfPhoto: '1967', people: ['Anna'] };
    await start(page, { prints: [['a', 'b'], ['c', 'd']], changes: { a: same, b: same, c: { ...same, notes: 'Album' }, d: { ...same, location: 'Trnava', dateOfPhoto: '1967-01-21', notes: 'Attic' } } });
    await startJoining(page);
    await expect(joining(page).getByRole('group')).toHaveCount(1); // which scan
    await button(joining(page), 'Back').click();
    await button(dialog(page), 'Later').click();
    await startJoining(page);
    await expect(joining(page).getByRole('group')).toHaveCount(4);
    const group = name => joining(page).getByRole('group', { name, exact: true });
    await expect(group('Location').getByRole('radio')).toHaveCount(2);
    await expect(group('Location').getByRole('radio', { name: /Nitra/ })).toBeChecked();
    await expect(group('Date Taken').getByRole('radio', { name: /21/ })).toBeChecked(); // the more precise one
    await expect(group('Internal notes').getByRole('radio', { name: 'Keep both' })).toBeChecked();
    await group('Location').getByRole('radio', { name: /Trnava/ }).check();
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('1 pair is left for later.');
    const { c, d } = await stored(page);
    expect(d).toBeUndefined();
    expect(c).toMatchObject({ location: 'Trnava', dateOfPhoto: '1967-01-21', notes: 'Album\n\nAttic' });
  });

  test('the larger scan is preselected, never one that needs rescanning', async ({ page }) => {
    await start(page, { prints: [['a', 'b'], ['c', 'd']], changes: { c: { needsRescan: true } } });
    const scan = name => joining(page).getByRole('group', { name: 'Which scan should be shown?', exact: true }).getByRole('radio', { name });
    await startJoining(page);
    await expect(scan(/a\.png/)).toBeChecked();
    await button(joining(page), 'Back').click();
    await button(dialog(page), 'Later').click();
    await startJoining(page);
    await expect(scan(/d\.png/)).toBeChecked();
    await expect(joining(page)).toContainText('Needs rescanning');
  });

  test('choosing the other scan swaps which photo stays, and the tags still sit on the faces', async ({ page }) => {
    const faces = await start(page, { changes: faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[1]))] }, b: { people: ['Boris'], faceTags: [tag('t2', 'Boris', middle(faces.b[2]))] } }) });
    await startJoining(page);
    await joining(page).getByRole('radio', { name: /b\.png/ }).check();
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('No photos are waiting');
    const { a, b } = await stored(page);
    expect(a).toBeUndefined();
    expect(b).toMatchObject({ mergedIds: ['a'], fileName: 'b.png', otherScans: [{ fileName: 'a.png', width: 900, height: 620 }] });
    near(b.faceTags.find(({ name }) => name === 'Anna'), middle(faces.b[1]));
    near(b.faceTags.find(({ name }) => name === 'Boris'), middle(faces.b[2]));
  });

  test('the next pair follows and the gallery has one tile less', async ({ page }) => {
    await start(page, { prints: [['a', 'b'], ['c', 'd']] });
    await startJoining(page);
    await expect(joining(page)).toContainText('Two photos become one. Both scans are kept.');
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 1');
    await expect(dialog(page)).toBeVisible();
    await expect(button(dialog(page), 'Same picture')).toBeFocused();
    await allSaved(page);
    await expect(tile(page, 'a')).toHaveCount(1);
    await expect(tile(page, 'b')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Duplicates (1)', exact: true })).toBeVisible();
  });

  test('photos in a series: compared while the series is one item, counted once, and found by the old address', async ({ page }) => {
    const series = { id: 'trip', name: 'Trip' }, in_ = people => ({ series, people });
    await start(page, { prints: [['a', 'b'], ['c', 'd']], changes: { a: in_(['Anna']), b: { series: { ...series, cover: true }, people: ['Anna', 'Boris'] }, c: in_(['Eva']) } });
    const card = page.locator('[data-series="trip"]:visible'), meta = page.locator('.rk-title-meta'), duplicates = page.getByRole('button', { name: 'Duplicates (1)', exact: true });
    await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 2');
    await expect(card).toHaveAccessibleName(/^Trip, .*3$/);
    await join(page);
    await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 1');
    await allSaved(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(card).toHaveAccessibleName(/^Trip, .*2$/);
    await expect(meta).toHaveText('3 photos · 3 people');
    expect((await stored(page)).a.series).toEqual({ ...series, cover: true });

    // From an open series all pairs are compared, and Escape closes only the comparison.
    await card.click();
    await expect(page.getByRole('heading', { name: 'Trip', exact: true })).toBeVisible();
    await duplicates.click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Trip', exact: true })).toBeVisible();
    await expect(tile(page, 'a')).toBeVisible();
    await expect(tile(page, 'd')).toHaveCount(0);

    await page.goto('/?page=photos&series=trip&photo=b&edit');
    await expect(scans(page).getByRole('listitem')).toHaveCount(2);
    await expect.poll(() => new URL(page.url()).searchParams.get('photo')).toBe('a');
  });

  test.describe('a third scan that was only found similar to the removed one', () => {
    /** The check goes on in the background. Notes which pictures it compares. */
    const checking = page => page.addInitScript(() => {
      localStorage.setItem('ancestry-lens-duplicates-paused', 'false');
      window.compared = 0;
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url, options) { super(url, options); this.duplicates = String(url).includes('duplicates.worker'); }
        postMessage(message, ...rest) { if (this.duplicates && message.type === 'match') window.compared++; super.postMessage(message, ...rest); }
      };
    });
    const three = [['a', 'b', 'c']], matchesOf = photo => photo.duplicateCheck.matches.map(({ photoId }) => photoId);

    for (const [where, matches] of [['its own data', { a: { b: 0.95 }, c: { b: 0.9 } }], ['the data of the removed one', { a: { b: 0.95 }, b: { c: 0.9 } }]])
      test(`is compared with the kept one, known from ${where}`, async ({ page }) => {
        await checking(page);
        await start(page, { prints: three, matches });
        await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 2');
        await join(page);
        await expect.poll(async () => matchesOf((await stored(page)).c), { timeout: 30000 }).toEqual(['a']);
        expect(await page.evaluate(() => window.compared)).toBe(1); // only this pair
        await page.keyboard.press('Escape');
        await page.goto('/?page=photos&edit&duplicates');
        await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 1');
        await join(page);
        await expect(dialog(page)).toContainText('No photos are waiting');
        const { a, b, c } = await stored(page);
        expect([b, c]).toEqual([undefined, undefined]);
        expect(a.otherScans).toHaveLength(2);
      });

    test('is not offered when it cannot be lined up with the kept one, and that is not tried again', async ({ page }) => {
      await checking(page);
      await start(page, { prints: [['a', 'b'], ['c']], matches: { a: { b: 0.95 }, c: { b: 0.9 } } });
      await join(page);
      await expect.poll(async () => matchesOf((await stored(page)).c), { timeout: 30000 }).toEqual([]);
      await page.goto('/?page=photos&edit');
      await expect(tile(page, 'c')).toBeVisible();
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1000)));
      expect(await page.evaluate(() => window.compared)).toBe(0);
      await expect(page.getByRole('button', { name: /^Duplicates/ })).toHaveCount(0);
    });

    for (const [other, changes] of [['removed', { c: { separateFrom: ['b'] } }], ['kept', { a: { separateFrom: ['c'] } }]])
      test(`is not offered when it was called a separate shot of the ${other} one`, async ({ page }) => {
        await checking(page);
        await start(page, { prints: three, matches: { a: { b: 0.95 }, c: { b: 0.9 } }, changes });
        await join(page);
        await expect.poll(async () => (await stored(page)).b).toBeUndefined();
        await page.goto('/?page=photos&edit');
        await expect(tile(page, 'c')).toBeVisible();
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1000)));
        expect(await page.evaluate(() => window.compared)).toBe(0);
        await expect(page.getByRole('button', { name: /^Duplicates/ })).toHaveCount(0);
      });
  });

  test('two people on one face: one tag is chosen and both people stay', async ({ page }) => {
    await start(page, { changes: faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[0]))] }, b: { people: ['Eva'], faceTags: [tag('t2', 'Eva', middle(faces.b[0]))] } }) });
    await startJoining(page);
    const face = joining(page).getByRole('group', { name: 'Who is this?', exact: true });
    await expect(face).toContainText('The other person stays on the photo as well.');
    await face.getByRole('radio', { name: 'Eva' }).check();
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('No photos are waiting');
    const { a } = await stored(page);
    expect(a.people.sort()).toEqual(['Anna', 'Eva']);
    expect(a.faceTags.map(({ name }) => name)).toEqual(['Eva']);
  });

  test('what has no place on the chosen scan is said before', async ({ page }) => {
    await start(page, { changes: { a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', { x: 1, y: 50 })], rejectedFaces: [{ x: 1, y: 40, name: 'Eva' }] } } });
    await startJoining(page);
    await expect(joining(page)).not.toContainText('no place');
    await joining(page).getByRole('radio', { name: /b\.png/ }).check();
    await expect(joining(page)).toContainText('no place on the chosen scan: Anna.');
    await expect(joining(page)).toContainText('stay on the photo');
    await expect(joining(page)).toContainText('1 note that a face is not a certain person');
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('No photos are waiting');
    expect((await stored(page)).b).toMatchObject({ people: ['Anna'], faceTags: [] });
  });

  test.describe('a better scan', () => {
    const rejected = [{ x: 60, y: 60, name: 'Cyril' }];
    /** b was added as a better scan of a. `apart`: it shows another print, so the two cannot be lined up. */
    const rescanned = (page, { apart = true, changes = {}, ...options } = {}) => start(page, { prints: apart ? [['a'], ['c', 'b']] : [['a', 'b']], matches: {}, ...options,
      changes: faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[1]))], rejectedFaces: rejected, ...changes.a }, b: { rescanOf: 'a', ...changes.b } }) });
    const open = async page => { await button(dialog(page), 'Same picture').click(); await expect(joining(page)).toContainText(/900 × 620/); await expect(joining(page)).toContainText(/700 × \d+/); await expect(joining(page)).not.toContainText('Comparing', { timeout: 15000 }); };
    const choose = (page, name) => joining(page).getByRole('radio', { name }).check();

    test('that cannot be lined up can be joined: the faces without a place are said before, and the names stay', async ({ page }) => {
      await rescanned(page);
      await open(page);
      await expect(joining(page)).toContainText('Added as a better scan');
      await choose(page, /a\.png/);
      await expect(joining(page)).not.toContainText('no place'); // the faces of a stay on a
      await choose(page, /b\.png/);
      await expect(joining(page)).toContainText('These two pictures could not be lined up');
      await expect(joining(page)).toContainText('no place on the chosen scan: Anna. The people stay on the photo.');
      await expect(joining(page)).toContainText('1 note that a face is not a certain person');
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      const { a, b } = await stored(page);
      expect(a).toBeUndefined();
      expect(b).toMatchObject({ people: ['Anna'], faceTags: [], mergedIds: ['a'], otherScans: [{ fileName: 'a.png' }] });
      expect(b).not.toHaveProperty('rescanOf');
      await page.goto('/?page=photos&edit');
      await expect(tile(page, 'b')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Duplicates/ })).toHaveCount(0);
    });

    test('is not named any more when the other photo is kept', async ({ page }) => {
      await rescanned(page);
      await open(page);
      await choose(page, /a\.png/);
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      const { a, b } = await stored(page);
      expect(b).toBeUndefined();
      expect(a).toMatchObject({ mergedIds: ['b'], faceTags: [{ name: 'Anna' }] });
      expect(a).not.toHaveProperty('rescanOf');
    });

    test('that nobody has compared yet is lined up first, so its faces go along', async ({ page }) => {
      const faces = await rescanned(page, { apart: false });
      await open(page);
      await choose(page, /b\.png/);
      await expect(joining(page)).not.toContainText('could not be lined up');
      await expect(joining(page)).not.toContainText('chosen scan: Anna');
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      near((await stored(page)).b.faceTags[0], middle(faces.b[1]));
    });

    for (const [kept, removed] of [['a', 'b'], ['b', 'a']]) test(`stays a pair when joining broke off, and can be finished after a reload (${kept} is kept)`, async ({ page }) => {
      await rescanned(page);
      await open(page);
      await choose(page, new RegExp(`${kept}\\.png`));
      await failOnce(page, 'deletePhoto');
      await button(joining(page), 'Join photos').click();
      await expect(joining(page).getByRole('alert')).toContainText('Nothing was lost');
      expect((await stored(page)).b.rescanOf).toBe('a');
      await page.reload();
      await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 1');
      await expect(dialog(page)).toContainText('Added as a better scan');
      await open(page);
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      const photos = await stored(page);
      expect(photos[removed]).toBeUndefined();
      expect(photos[kept]).toMatchObject({ people: ['Anna'], mergedIds: [removed] });
      expect(photos[kept]).not.toHaveProperty('rescanOf');
    });

    test('stays a pair when the other photo was changed after joining broke off', async ({ page }) => {
      await rescanned(page);
      await open(page);
      await choose(page, /b\.png/);
      await failOnce(page, 'deletePhoto');
      await button(joining(page), 'Join photos').click();
      await expect(joining(page).getByRole('alert')).toContainText('Nothing was lost');
      await elsewhere(page, 'a', { location: 'Trnava' });
      await button(joining(page), 'Try again').click();
      await expect(joining(page).getByRole('alert')).toContainText('changed elsewhere');
      // The next try notices that the joined photo misses something and takes the join back, the one after it is new.
      await button(joining(page), 'Join photos').click();
      await expect.poll(async () => { const { b } = await stored(page); return [b.mergedIds ?? [], b.rescanOf]; }).toEqual([[], 'a']);
      await expect(joining(page).getByRole('alert')).toContainText('changed elsewhere');
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      expect((await stored(page)).b).toMatchObject({ location: 'Trnava', mergedIds: ['a'] });
    });

    test('is preselected, unless it needs rescanning', async ({ page }) => {
      await rescanned(page);
      await open(page);
      await expect(joining(page).getByRole('radio', { name: /b\.png/ })).toBeChecked(); // though a is larger
      await elsewhere(page, 'b', { needsRescan: true });
      await page.reload();
      await open(page);
      await expect(joining(page).getByRole('radio', { name: /a\.png/ })).toBeChecked();
    });

    test('gives only the picture: every answer of the old photo is preselected, and can be changed', async ({ page }) => {
      const trip = { id: 't', name: 'Výlet', cover: true }, person = (name, face) => ({ people: [name], faceTags: [tag(name, name, middle(face))] });
      await rescanned(page, { apart: false, changes: {} });
      await elsewhere(page, 'a', { dateOfPhoto: '1974', location: 'Vzorov', description: 'Dvor', series: trip });
      const [face] = (await stored(page)).a.faceTags;
      await elsewhere(page, 'b', { dateOfPhoto: '1975', unconfirmed: { date: true }, location: 'Dolný Vzorov', description: 'Dom', series: { id: 'w', name: 'Svadba' } });
      expect(face.name).toBe('Anna');
      await page.reload();
      await open(page);
      const group = name => joining(page).getByRole('group', { name, exact: true });
      await expect(joining(page).getByRole('radio', { name: /b\.png/ })).toBeChecked();
      const preselected = async () => { for (const [name, value] of [['Date Taken', /1974/], ['Location', /^Vzorov$/], ['Description', /Dvor/], ['Series', /Výlet/]]) await expect(group(name).getByRole('radio', { name: value })).toBeChecked(); };
      await preselected();
      await choose(page, /a\.png/);
      await preselected();
      await choose(page, /b\.png/);
      await group('Location').getByRole('radio', { name: /Dolný/ }).check();
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      const { a, b } = await stored(page);
      expect(a).toBeUndefined();
      expect(b).toMatchObject({ mergedIds: ['a'], dateOfPhoto: '1974', location: 'Dolný Vzorov', description: 'Dvor', series: trip, people: ['Anna'] });
      expect(b.unconfirmed?.date).toBeUndefined();
    });

    test('leaves the name of a face as it was, unless another one is chosen', async ({ page }) => {
      await start(page, { matches: {}, changes: faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[1]))] }, b: { rescanOf: 'a', people: ['Eva'], faceTags: [tag('t2', 'Eva', middle(faces.b[1]))] } }) });
      await open(page);
      await expect(joining(page).getByRole('group', { name: 'Who is this?', exact: true }).getByRole('radio', { name: /Anna/ })).toBeChecked();
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      const { b } = await stored(page);
      expect(b.faceTags.map(({ name }) => name)).toEqual(['Anna']);
      expect(b.people.sort()).toEqual(['Anna', 'Eva']);
    });

    /** Another job keeps the queue, as when its download stands still. */
    const blocked = async page => {
      await page.evaluate(async () => { const { runImageInference } = await import('/services/inferenceScheduler.ts'); void runImageInference(() => new Promise(resolve => { window.goOn = resolve; }), { priority: 100 }); });
      await page.waitForFunction(() => Boolean(window.goOn));
      await page.getByRole('button', { name: /^Duplicates \(\d+\)$/ }).click();
    };
    const FAILED = 'could not be compared just now';

    test('that waits for another job can be left, and joined after a while', async ({ page }) => {
      test.slow();
      await rescanned(page, { apart: false, address: '?page=photos&edit' });
      await blocked(page);
      const since = Date.now();
      await startJoining(page);
      await expect(joining(page)).toContainText('Comparing the two scans');
      await expect(button(joining(page), 'Join photos')).toHaveAttribute('aria-disabled', 'true');
      await button(joining(page), 'Back').click();
      await button(dialog(page), 'Close').first().click();
      await expect(dialog(page)).toHaveCount(0);
      await page.getByRole('button', { name: /^Duplicates \(\d+\)$/ }).click();
      await startJoining(page);
      await expect(joining(page)).toContainText(FAILED, { timeout: 25000 });
      expect(Date.now() - since).toBeLessThan(35000);
      await expect(joining(page)).not.toContainText('could not be lined up');
      await expect(joining(page)).toContainText('no place on the chosen scan: Anna');
      await button(joining(page), 'Back').click();
      await startJoining(page);
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      expect((await stored(page)).b).toMatchObject({ people: ['Anna'], faceTags: [], mergedIds: ['a'] });
    });

    test('that could not be compared in time is compared again, and its faces go along', async ({ page }) => {
      test.slow();
      const faces = await rescanned(page, { apart: false, address: '?page=photos&edit' });
      await blocked(page);
      await startJoining(page);
      await expect(joining(page)).toContainText(FAILED, { timeout: 25000 });
      await page.evaluate(() => window.goOn());
      await button(joining(page), 'Compare again').click();
      await expect(joining(page)).not.toContainText(FAILED);
      await expect(joining(page)).toContainText('Two photos become one', { timeout: 15000 });
      await expect(joining(page)).not.toContainText('Anna');
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      near((await stored(page)).b.faceTags[0], middle(faces.b[1]));
    });

    for (const [language, same, texts, again] of [['en', 'Same picture', FAILED, 'Compare again'], ['sk', 'Tá istá fotografia', 'sa teraz nepodarilo porovnať', 'Znova porovnať']]) test(`an error while comparing is told apart from two different pictures (${language})`, async ({ page }) => {
      await rescanned(page, { language, address: '?page=photos&edit' });
      await page.route('**/duplicates.worker*', route => route.abort());
      await page.reload();
      await page.getByRole('button', { name: /^(Duplicates|Duplikáty) \(\d+\)$/ }).click();
      const window = page.locator('dialog[open]');
      await button(window, same).click();
      await expect(window).toContainText(texts, { timeout: 15000 });
      await expect(button(window, again)).toBeVisible();
      await page.unroute('**/duplicates.worker*');
      await button(window, again).click();
      await expect(window).toContainText(language === 'en' ? 'could not be lined up' : 'nepodarilo zarovnať', { timeout: 15000 });
      await expect(button(window, again)).toHaveCount(0);
    });

    test('is a pair with the photo that the other one was joined into', async ({ page }) => {
      await start(page, { prints: [['a', 'c'], ['b']], matches: { a: { c: 0.9 } }, changes: { b: { rescanOf: 'c' } } });
      await button(dialog(page), 'Later').click();
      await join(page);
      await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 1');
      const { b, c } = await stored(page);
      expect([b.rescanOf, c]).toEqual(['c', undefined]);
      await expect(dialog(page)).toContainText('Added as a better scan');
      await button(dialog(page), 'Same picture').click();
      await expect(joining(page)).not.toContainText('Comparing', { timeout: 15000 });
      await button(joining(page), 'Join photos').click();
      await expect(dialog(page)).toContainText('No photos are waiting');
      const photos = Object.values(await stored(page));
      expect(photos).toHaveLength(1);
      expect(photos[0]).not.toHaveProperty('rescanOf');
    });
  });

  test('old links and portraits lead to the kept photo', async ({ page }) => {
    const faces = await start(page, { changes: { b: { people: ['Anna'] } },
      tree: faces => ({ rootId: 'anna', people: [{ id: 'anna', name: 'Anna', avatarPhotoId: 'b', avatarCrop: { ...middle(faces.b[2]), zoom: 3 } }], families: [] }) });
    await join(page);
    await expect(dialog(page)).toContainText('No photos are waiting');
    const [person] = await page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadFamilyTree()).people);
    expect(person.avatarPhotoId).toBe('a');
    near(person.avatarCrop, middle(faces.a[2]));
    expect(person.avatarCrop.zoom).toBeGreaterThan(3); // the kept scan shows more, so the face is smaller on it
    await page.goto('/?photo=b&edit');
    await expect(editorOf(page)).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('photo')).toBe('a');
    await expect(page.getByText('no longer', { exact: false })).toHaveCount(0);
  });

  test('in a folder, the pictures stay on screen', async ({ page }) => {
    await start(page, { folder: true });
    await join(page);
    await expect(dialog(page)).toContainText('No photos are waiting');
    await page.keyboard.press('Escape');
    const shown = image => expect.poll(() => image.evaluate(async element => (await fetch(element.src)).ok && element.naturalWidth, undefined)).toBeTruthy();
    await shown(tile(page, 'a').getByRole('img').first());
    await tile(page, 'a').click();
    await expect(scans(page).getByRole('listitem')).toHaveCount(2);
    await scans(page).scrollIntoViewIfNeeded();
    await shown(scans(page).getByRole('img', { name: 'b.png', exact: true }));
    await scans(page).getByRole('button', { name: /^Show this one/ }).click();
    await expect(scans(page).getByRole('listitem').first()).toContainText(/b\.png.*Shown now/, { timeout: 15000 });
    await shown(editorOf(page).getByRole('img', { name: 'Main view', exact: true }));
    await shown(scans(page).getByRole('img', { name: 'a.png', exact: true }));
  });

  test('three copies are joined two at a time', async ({ page }) => {
    await start(page, { prints: [['a', 'b', 'c']] });
    await join(page);
    await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 1');
    await join(page);
    await expect(dialog(page)).toContainText('No photos are waiting');
    const photos = await stored(page);
    expect(Object.keys(photos)).toEqual(['a']);
    expect(photos.a.otherScans.map(({ fileName }) => fileName).sort()).toEqual(['b.png', 'c.png']);
    expect(photos.a.mergedIds.sort()).toEqual(['b', 'c']);
  });

  test('a failed deletion is told and can be repeated', async ({ page }) => {
    const faces = await start(page, { changes: { b: { people: ['Anna'], notes: 'Attic' }, a: { notes: 'Album' } },
      tree: faces => ({ rootId: 'anna', people: [{ id: 'anna', name: 'Anna', avatarPhotoId: 'b', avatarCrop: { ...middle(faces.b[1]), zoom: 3 } }], families: [] }) });
    await failOnce(page, 'deletePhoto');
    await join(page);
    await expect(joining(page).getByRole('alert')).toContainText('Nothing was lost');
    expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'b']);
    await button(joining(page), 'Try again').click();
    await expect(dialog(page)).toContainText('No photos are waiting');
    const { a, b } = await stored(page);
    expect(b).toBeUndefined();
    expect(a).toMatchObject({ notes: 'Album\n\nAttic', people: ['Anna'] });
    expect(a.otherScans).toHaveLength(1);
    // The portrait was moved once.
    near(await page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadFamilyTree()).people[0].avatarCrop), middle(faces.a[1]));
  });

  test('while the family tree is loaded again, the other photo stays', async ({ page }) => {
    await start(page, { tree: faces => ({ rootId: 'anna', people: [{ id: 'anna', name: 'Anna', avatarPhotoId: 'b', avatarCrop: { ...middle(faces.b[1]), zoom: 3 } }], families: [] }) });
    await page.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts'), { joinPhotos, loadFamilyTree } = storageService;
      storageService.joinPhotos = (...args) => {
        const onKept = args[5];
        args[5] = async () => { await new Promise(resolve => { window.goOn = resolve; }); await onKept(); };
        return joinPhotos.apply(storageService, args).finally(() => { window.joinEnded = true; });
      };
      storageService.loadFamilyTree = async () => { window.treeLoading = true; await new Promise(resolve => { window.treeAnswers = resolve; }); return loadFamilyTree.call(storageService); };
    });
    await join(page);
    await page.waitForFunction(() => Boolean(window.goOn));
    // Closing Settings loads the archive again. Here they are behind the open window.
    await page.getByRole('button', { name: 'Settings', exact: true, includeHidden: true }).first().evaluate(button => button.click());
    await page.getByRole('button', { name: /^Close: /, includeHidden: true }).first().evaluate(button => button.click());
    await page.waitForFunction(() => window.treeLoading);
    await page.evaluate(() => window.goOn());
    await page.waitForFunction(() => window.joinEnded);
    await page.evaluate(() => window.treeAnswers());
    expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'b']);
  });

  test('a photo changed elsewhere is told, and both are loaded again', async ({ page }) => {
    await start(page, { changes: { a: { location: 'Nitra' }, b: { location: 'Nitra' } } });
    await startJoining(page);
    await expect(joining(page).getByRole('group')).toHaveCount(1);
    await elsewhere(page, 'b', { location: 'Trnava' });
    await button(joining(page), 'Join photos').click();
    await expect(joining(page).getByRole('alert')).toContainText('changed elsewhere');
    await expect(joining(page).getByRole('group', { name: 'Location', exact: true }).getByRole('radio', { name: /Trnava/ })).toBeVisible();
    expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'b']);
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('No photos are waiting');
  });

  test('a picture that cannot be reached is for later', async ({ page }) => {
    await start(page);
    await page.evaluate(async () => {
      const { storageService, PictureUnavailable } = await import('/services/storageService.ts');
      storageService.joinPhotos = async () => { throw new PictureUnavailable('offline'); };
    });
    await join(page);
    await expect(joining(page).getByRole('alert')).toContainText('cannot be reached right now');
    // The kept photo may be saved already, so it must not say that nothing was changed.
    await expect(joining(page).getByRole('alert')).toContainText('not joined completely yet. Nothing was lost');
    await expect(joining(page).getByRole('alert')).toContainText('later');
    await expect(joining(page).getByRole('alert')).not.toContainText('nothing was changed');
    await expect(button(joining(page), 'Try again')).toHaveCount(0);
  });
});

test.describe('while photos are joined, the next pair can be decided', () => {
  /** Every deletion waits for `goOn()`, and with it everything else that is to be saved. Counts the joins that run at once. */
  const hold = page => page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), { adapter, joinPhotos } = storageService, { deletePhoto } = adapter;
    let open, running = 0;
    const gate = new Promise(resolve => { open = resolve; });
    Object.assign(window, { goOn: open, atOnce: 0, held: 0 });
    adapter.deletePhoto = async (...args) => { window.held++; await gate; return deletePhoto.apply(adapter, args); };
    storageService.joinPhotos = async (...args) => { window.atOnce = Math.max(window.atOnce, ++running); try { return await joinPhotos.apply(storageService, args); } finally { running--; } };
  });
  const goOn = page => page.evaluate(() => window.goOn());
  const isHeld = page => page.waitForFunction(() => window.held > 0);
  const position = page => dialog(page).getByRole('status').first();

  test('it comes at once, and the joins are done one after the other', async ({ page }) => {
    await start(page, { prints: [['a', 'b'], ['c', 'd'], ['e', 'f']] });
    await hold(page);
    await join(page);
    await expect(position(page)).toHaveText('1 of 2');
    await expect(dialog(page)).toContainText('Joining 1 pair…');
    await expect(button(dialog(page), 'Same picture')).toBeFocused();
    await isHeld(page);
    await join(page);
    await expect(position(page)).toHaveText('1 of 1');
    await expect(dialog(page)).toContainText('Joining 2 pairs…');
    // A photo that is being joined must not be edited.
    await expect(button(dialog(page), 'Close')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeVisible();
    await goOn(page);
    await expect(dialog(page)).not.toContainText('Joining');
    await expect(button(dialog(page), 'Close')).toBeEnabled();
    await expect(position(page)).toHaveText('1 of 1');
    expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'c', 'e', 'f']);
    expect(await page.evaluate(() => window.atOnce)).toBe(1);
  });

  test('after the last pair the window says what is still going on', async ({ page }) => {
    await start(page);
    await hold(page);
    await join(page);
    await expect(dialog(page)).toContainText('Joining 1 pair…');
    await expect(dialog(page)).not.toContainText('No photos are waiting');
    await goOn(page);
    await expect(dialog(page)).toContainText('No photos are waiting');
    await expect(button(dialog(page), 'Close').last()).toBeFocused();
  });

  test('Back closes the window only when everything is saved', async ({ page }) => {
    await start(page, { prints: [['a', 'b'], ['c', 'd']], address: '?page=photos&edit' });
    await page.getByRole('button', { name: 'Duplicates (2)', exact: true }).click();
    await hold(page);
    await join(page);
    await isHeld(page);
    await page.goBack();
    await page.waitForTimeout(300); // it must stay
    await expect(dialog(page)).toContainText('Joining 1 pair…');
    await goOn(page);
    await allSaved(page);
    await page.goBack();
    await expect(dialog(page)).toHaveCount(0);
    expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'c', 'd']);
  });

  test('a pair with one of the same photos waits', async ({ page }) => {
    await start(page, { prints: [['a', 'b', 'c'], ['d', 'e']] });
    await hold(page);
    await join(page);
    await startJoining(page);
    await expect(joining(page)).toContainText('d.png');
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('Joining 2 pairs…');
    await expect(button(dialog(page), 'Same picture')).toHaveCount(0);
    await goOn(page);
    await startJoining(page);
    await expect(joining(page)).toContainText('c.png');
  });

  test('one that fails comes back next, with the answers', async ({ page }) => {
    await start(page, { prints: [['a', 'b'], ['c', 'd'], ['e', 'f']], changes: { a: { location: 'Nitra' }, b: { location: 'Trnava' } } });
    await page.evaluate(async () => {
      const { storageService: { adapter } } = await import('/services/storageService.ts'), { deletePhoto } = adapter;
      adapter.deletePhoto = async () => { await new Promise(resolve => { window.goOn = resolve; }); adapter.deletePhoto = deletePhoto; throw new Error('Test failure'); };
    });
    await startJoining(page);
    await joining(page).getByRole('radio', { name: /b\.png/ }).check();
    await joining(page).getByRole('radio', { name: /Nitra/ }).check();
    await button(joining(page), 'Join photos').click();
    await page.waitForFunction(() => Boolean(window.goOn));
    await startJoining(page);
    await goOn(page);
    // The pair on screen stays until it is decided.
    await expect(joining(page)).toContainText('c.png');
    await button(joining(page), 'Back').click();
    await expect(dialog(page).getByRole('alert')).toContainText('could not be saved');
    await button(dialog(page), 'Later').click();
    await expect(joining(page).getByRole('alert')).toContainText('Nothing was lost');
    await expect(joining(page).getByRole('radio', { name: /b\.png/ })).toBeChecked();
    await button(joining(page), 'Try again').click();
    await expect.poll(async () => Object.keys(await stored(page)).sort()).toEqual(['b', 'c', 'd', 'e', 'f']);
    expect((await stored(page)).b.location).toBe('Nitra');
    await expect(dialog(page).getByRole('alert')).toHaveCount(0);
  });

  test('one that waits is joined though the one before it changed what is known about its photo', async ({ page }) => {
    // What was found similar to b is kept with c when b goes.
    await start(page, { prints: [['a', 'b'], ['c', 'd']], matches: { a: { b: 0.95 }, b: { c: 0.3 }, c: { d: 0.9 } } });
    await hold(page);
    await page.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts'), { saveDuplicateCheck } = storageService, gate = new Promise(resolve => { window.saveChecks = resolve; });
      storageService.saveDuplicateCheck = async (...args) => { window.checks = (window.checks ?? 0) + 1; await gate; return saveDuplicateCheck.apply(storageService, args); };
    });
    await join(page);
    await page.waitForFunction(() => window.checks);
    await join(page);
    await page.evaluate(() => window.saveChecks());
    await goOn(page);
    await expect(dialog(page)).toContainText('No photos are waiting');
    expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'c']);
  });

  test('one that waits is not joined when its photo was changed elsewhere meanwhile, and leaving the page asks', async ({ page }) => {
    await start(page, { prints: [['a', 'b'], ['c', 'd']] });
    const asks = () => page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; });
    expect(await asks()).toBe(false);
    await hold(page);
    await join(page);
    await isHeld(page);
    await join(page);
    expect(await asks()).toBe(true);
    await elsewhere(page, 'd', { location: 'Trnava' });
    await goOn(page);
    await expect(joining(page).getByRole('alert')).toContainText('changed elsewhere');
    expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'c', 'd']);
    expect(await asks()).toBe(false);
  });

  test('separate shots need not wait for it either, and come back when that fails', async ({ page }) => {
    await start(page, { prints: [['a', 'b'], ['c', 'd'], ['e', 'f']] });
    await hold(page);
    await join(page);
    await isHeld(page);
    await button(dialog(page), 'Separate shots').click();
    await expect(position(page)).toHaveText('1 of 1');
    expect((await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.adapter.loadPhotos())).some(photo => photo.separateFrom)).toBe(false);
    await page.evaluate(async () => { const { storageService: { adapter } } = await import('/services/storageService.ts'); adapter.saveResult = async () => { throw new Error('Test failure'); }; adapter.savePhoto = adapter.saveResult; });
    await goOn(page);
    await expect(dialog(page).getByRole('alert')).toContainText('could not be saved');
    await button(dialog(page), 'Later').click();
    await expect(position(page)).toHaveText('2 of 2');
    await expect(dialog(page).getByRole('alert')).toContainText('Check the connection');
  });
});

test('a text whose save had failed is saved before two photos are joined, or they are not', async ({ page }) => {
  await start(page, { address: '?page=photos&edit' });
  const [shown, other] = ['b', 'a'];
  await tile(page, shown).click();
  await page.evaluate(async () => {
    const { storageService: { adapter } } = await import('/services/storageService.ts'), { savePhoto } = adapter;
    adapter.savePhoto = async () => { throw new Error('Test failure'); };
    window.online = () => { adapter.savePhoto = savePhoto; };
  });
  await editorOf(page).getByRole('button', { name: 'File details', exact: true }).click();
  const back = editorOf(page).getByRole('textbox', { name: 'Text on the back', exact: true });
  await back.fill('Pre Evu');
  await back.blur();
  await expect(editorOf(page)).toContainText('Changes could not be saved');
  await editorOf(page).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: /^Duplicates \(\d+\)$/ }).click();
  await join(page);
  await expect(joining(page).getByRole('alert')).toBeVisible();
  expect(Object.keys(await stored(page)).sort()).toEqual(['a', 'b']);
  await page.evaluate(() => window.online());
  await button(joining(page), 'Try again').click();
  await expect(dialog(page)).toContainText('No photos are waiting', { timeout: 15000 });
  const photos = await stored(page);
  expect(photos[shown]).toBeUndefined();
  expect(Object.values(photos[other].fileDetails)).toEqual([{ back: 'Pre Evu' }]);
});

/** The page has something in `b` that could not be saved, and another device joins the two photos. */
const typedThenJoinedElsewhere = async (page, type) => {
  await start(page, { address: '?page=photos&edit' });
  await tile(page, 'b').click();
  await page.evaluate(async () => {
    const { storageService: { adapter } } = await import('/services/storageService.ts'), { savePhoto } = adapter;
    adapter.savePhoto = async () => { throw new Error('Test failure'); };
    window.online = () => { adapter.savePhoto = savePhoto; };
  });
  await type();
  await expect(editorOf(page)).toContainText('Changes could not be saved');
  await editorOf(page).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: /^Duplicates \(\d+\)$/ }).click();
  await startJoining(page);
  await page.evaluate(async () => {
    online();
    const { storageService: { adapter } } = await import('/services/storageService.ts'), { joinPhotos } = await import('/services/scanStorage.ts');
    const photos = new Map((await adapter.loadPhotos()).map(photo => [photo.id, photo])), [a, b] = ['a', 'b'].map(id => photos.get(id));
    await joinPhotos(work => work({ adapter, photos: () => [...photos.values()], remember: () => {}, forget: () => {} }), a, b, [a, b], null, { fields: {}, faces: {} }, async () => {});
  });
  await button(joining(page), 'Join photos').click();
};
test('a file text that was not saved waits at the kept photo when another device joined the two', async ({ page }) => {
  await typedThenJoinedElsewhere(page, async () => {
    await editorOf(page).getByRole('button', { name: 'File details', exact: true }).click();
    const back = editorOf(page).getByRole('textbox', { name: 'Text on the back', exact: true });
    await back.fill('Pre Evu');
    await back.blur();
  });
  await expect(dialog(page)).toContainText('No photos are waiting', { timeout: 15000 });
  expect(Object.keys(await stored(page))).toEqual(['a']);
  await button(dialog(page), 'Close').last().click();
  await expect(tile(page, 'b')).toHaveCount(0);
  await tile(page, 'a').click();
  await expect(editorOf(page).getByRole('list', { name: 'Texts that were not saved', exact: true })).toContainText('Pre Evu');
  await button(editorOf(page), 'Use here').click();
  await expect.poll(async () => Object.values((await stored(page)).a.fileDetails ?? {}).map(({ back }) => back).filter(Boolean)).toEqual(['Pre Evu']);
});
test('another text that was not saved keeps its photo on the page when another device joined the two', async ({ page }) => {
  await typedThenJoinedElsewhere(page, async () => {
    const description = editorOf(page).getByRole('textbox', { name: 'Description', exact: true });
    await description.fill('Typed description');
    await description.blur();
  });
  await expect(dialog(page)).toContainText('No photos are waiting', { timeout: 15000 });
  await button(dialog(page), 'Close').last().click();
  await tile(page, 'b').click();
  await expect(editorOf(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Typed description');
  await expect(editorOf(page)).toContainText('Changes could not be saved');
});

test('what is read again while the joining is still loading is not undone by it', async ({ page }) => {
  await start(page);
  let load, asked;
  const wait = new Promise(resolve => { load = resolve; }), loading = new Promise(resolve => { asked = resolve; });
  await page.route('**/services/scanStorage.ts*', async route => { asked(); await wait; await route.continue(); });
  await startJoining(page);
  const before = await stored(page), changed = Object.fromEntries(['a', 'b'].map(id => [id, { description: `New ${id}`, fileDetails: { [before[id].originalRevision]: { back: `Back ${id}` } } }]));
  for (const id of ['a', 'b']) await elsewhere(page, id, changed[id]);
  await button(joining(page), 'Join photos').click();
  await loading;
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); for (const id of ['a', 'b']) await storageService.refreshPhoto(id); });
  load();
  await expect(joining(page).getByRole('alert')).toBeVisible();
  expect(await stored(page)).toMatchObject(changed);
});

test('file texts that wait to be used go along to the kept photo', async ({ page }) => {
  await start(page, { prints: [['a', 'b']] });
  const waiting = () => page.evaluate(async () => { const { keptTexts } = await import('/utils/keptTexts.ts'); return ['a', 'b'].map(id => keptTexts(id).map(({ value }) => value).sort()); });
  await page.evaluate(async () => { const { keepText } = await import('/utils/keptTexts.ts'); for (const id of ['a', 'b']) keepText(id, { scanId: `${id}-gone`, field: 'back', value: `Text ${id}` }); });
  await join(page);
  await expect.poll(async () => (await waiting()).sort()).toEqual([[], ['Text a', 'Text b']]);
  const [left] = await page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadPhotos()).map(({ id }) => id));
  expect((await waiting())[left === 'a' ? 0 : 1]).toHaveLength(2);
});

test('a relative’s suggestion and a portrait of the removed photo belong to the kept one', async ({ page }) => {
  const tree = structuredClone(TREE);
  tree.people[0].avatarPhotoId = 'old';
  const suggestion = { id: 's', kind: 'photo', targetId: 'old', field: 'location', value: 'Nitra', by: addressOf('eva'), byPersonId: 'cousin', createdAt: 5, status: 'waiting' };
  const { records } = await openCloudApp(page, { role: 'editor', personId: 'me', data: archive({ archive: { familyTree: tree }, suggestions: { s: suggestion },
    photos: { one: cloudPhoto('one', { description: 'Garden', mergedIds: ['old'], people: ['Me Novák'], personIds: ['me'] }) } }) });
  await page.goto('/');
  await page.getByRole('button', { name: 'Review (1)', exact: true }).click();
  const panel = editorOf(page).getByRole('region', { name: 'Review', exact: true });
  await expect(panel).toContainText('Nitra');
  await panel.getByRole('button', { name: /^Confirm|^Use/ }).first().click();
  await expect.poll(() => records.photos.one.location).toBe('Nitra');
  await expect.poll(() => records.suggestions.s.status).toBe('confirmed');
  await page.goto('/?page=tree');
  await expect(page.locator('.ft-portrait[data-photo-id=one]').first()).toBeAttached();
});

test.describe('scans in the editor', () => {
  /** Photo a holds the scans of a and b. */
  const joined = async (page, changes, more = {}) => {
    const faces = await start(page, { prints: [['a', 'b'], ['c', 'd']], changes, ...more });
    await join(page);
    await expect(dialog(page).getByRole('status').first()).toHaveText('1 of 1');
    await allSaved(page);
    await page.goto('/?photo=a&edit');
    await expect(scans(page)).toBeVisible();
    return faces;
  };
  const other = page => scans(page).getByRole('listitem').filter({ hasText: 'b.png' });

  test('there is no section with one scan; with two it names and measures them', async ({ page }) => {
    await joined(page);
    await expect(scans(page).getByRole('listitem')).toHaveCount(2);
    await expect(scans(page).getByRole('listitem').first()).toContainText(/a\.png.*Shown now/);
    await scans(page).scrollIntoViewIfNeeded();
    await expect(scans(page).getByRole('listitem').first()).toContainText('900 × 620');
    await expect(other(page)).toContainText(/700 × \d+/);
    await expect.poll(() => other(page).getByRole('img').evaluate(image => image.naturalWidth)).toBe(700);
    await page.goto('/?photo=c&edit');
    await expect(editorOf(page)).toBeVisible();
    await expect(editorOf(page).getByRole('button', { name: 'Add a better scan', exact: true })).toBeVisible();
    await expect(scans(page)).toHaveCount(0);
  });

  test('showing the other one moves the tags, and the pair list and the check follow', async ({ page }) => {
    const faces = await joined(page, faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[1]))] } }));
    // Comparing takes a moment, and it is said.
    await page.route('**/workers/duplicates.worker.ts*', async route => { await new Promise(resolve => setTimeout(resolve, 800)); await route.continue(); });
    await other(page).getByRole('button', { name: /^Show this one/ }).click();
    await expect(editorOf(page).getByRole('status').filter({ hasText: 'Comparing the two scans' })).toBeVisible();
    await expect(editorOf(page).getByRole('button', { name: 'Close', exact: true })).toBeDisabled();
    await expect(scans(page).getByRole('listitem').first()).toContainText(/b\.png.*Shown now/, { timeout: 15000 });
    const { a } = await stored(page);
    expect(a).toMatchObject({ fileName: 'b.png', otherScans: [{ fileName: 'a.png' }] });
    expect(a.duplicateCheck).toBeUndefined();
    near(a.faceTags[0], middle(faces.b[1]));
  });

  test('a tag that would lose its place is named first, and cancelling changes nothing', async ({ page }) => {
    await joined(page, { a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', { x: 1, y: 50 })] } });
    const before = await stored(page);
    await other(page).getByRole('button', { name: /^Show this one/ }).click();
    await expect(question(page)).toContainText('Anna', { timeout: 15000 });
    await button(question(page), 'Cancel').click();
    await expect(question(page)).toHaveCount(0);
    await expect(other(page).getByRole('button', { name: /^Show this one/ })).toBeEnabled();
    expect(await stored(page)).toEqual(before);
    await other(page).getByRole('button', { name: /^Show this one/ }).click();
    await button(question(page), 'Show it anyway').click();
    await expect(scans(page).getByRole('listitem').first()).toContainText('b.png');
    expect((await stored(page)).a).toMatchObject({ people: ['Anna'], faceTags: [] });
  });

  const CHECK = 'Check that the face tags sit on the faces.';
  const shows = (page, name) => expect(scans(page).getByRole('listitem').first()).toContainText(new RegExp(`${name}.*Shown now`), { timeout: 15000 });
  const showOther = page => other(page).getByRole('button', { name: /^Show this one/ }).click();
  const told = page => editorOf(page).getByRole('status').filter({ hasText: 'shown now. The previous one' });

  test('with tags, a match that is not certain is asked about first', async ({ page }) => {
    const faces = await joined(page, faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[1]))] } }), { stained: ['b'] });
    const before = await stored(page);
    await showOther(page);
    await expect(question(page)).toContainText('not certain that these are the same picture', { timeout: 15000 });
    await expect(question(page)).toContainText('Face tags will move to the places that were found');
    await expect(question(page)).not.toContainText('will not be kept');
    await button(question(page), 'Cancel').click();
    await expect(question(page)).toHaveCount(0);
    expect(await stored(page)).toEqual(before);
    await showOther(page);
    await button(question(page), 'Go on').click();
    await shows(page, 'b\\.png');
    await expect(told(page)).toContainText(CHECK);
    near((await stored(page)).a.faceTags[0], middle(faces.b[1]));
  });

  test('that and tags without a place are one question', async ({ page }) => {
    await joined(page, faces => ({ a: { people: ['Anna', 'Eva'], faceTags: [tag('t1', 'Anna', { x: 1, y: 50 }), tag('t2', 'Eva', middle(faces.a[1]))] } }), { stained: ['b'] });
    await showOther(page);
    await expect(question(page)).toContainText('not certain that these are the same picture', { timeout: 15000 });
    await expect(question(page)).toContainText('does not show the faces of: Anna.');
    await button(question(page), 'Go on').click();
    await shows(page, 'b\\.png');
    expect((await stored(page)).a.faceTags.map(({ name }) => name)).toEqual(['Eva']);
  });

  test('without tags nothing is asked, and nothing has to be checked', async ({ page }) => {
    await joined(page, {}, { stained: ['b'] });
    await showOther(page);
    await shows(page, 'b\\.png');
    await expect(told(page)).toBeVisible();
    await expect(told(page)).not.toContainText(CHECK);
  });

  test('a certain match with tags asks nothing, but says what to check', async ({ page }) => {
    await joined(page, faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[1]))] } }));
    await showOther(page);
    await shows(page, 'b\\.png');
    await expect(told(page)).toContainText(CHECK);
  });

  for (const [language, uncertain, goOn, check] of [['en', 'not certain that these are the same picture', 'Go on', CHECK], ['sk', 'Nie je isté, že je to tá istá fotografia', 'Pokračovať', 'Skontrolujte, či označenia tvárí sedia na tvárach.']]) {
    test(`a better scan that may be another picture is asked about too (${language})`, async ({ page }) => {
      const faces = await start(page, { language, address: '?photo=a&edit', prints: [['a']], changes: faces => ({ a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', middle(faces.a[1]))] } }) });
      const { url } = await paintPhoto(page, { seed: 5, size: 1200, part: PART, stain: 20 }), editor = page.locator('dialog[open], [role=dialog]').first();
      const add = async () => {
        page.once('dialog', asked => asked.accept());
        await editor.locator('input[type=file]').setInputFiles({ name: 'better.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(url.split(',')[1], 'base64') });
      };
      const before = await stored(page);
      await add();
      const asked = page.locator('dialog[open]').filter({ hasText: uncertain });
      await expect(asked).toBeVisible({ timeout: 15000 });
      await asked.getByRole('button', { name: language === 'en' ? 'Cancel' : 'Zrušiť', exact: true }).click();
      await expect(asked).toHaveCount(0);
      expect(await stored(page)).toEqual(before);
      await add();
      await button(asked, goOn).click();
      await expect(page.getByRole('status').filter({ hasText: check })).toBeVisible({ timeout: 15000 });
      expect((await stored(page)).a).toMatchObject({ fileName: 'better.jpg', otherScans: [{ fileName: 'a.png' }] });
      expect(faces.a).toHaveLength(4);
    });
  }

  test('a portrait that could not be moved along is told', async ({ page }) => {
    await joined(page, {}, { tree: faces => ({ rootId: 'anna', people: [{ id: 'anna', name: 'Anna', avatarPhotoId: 'a', avatarCrop: { ...middle(faces.a[1]), zoom: 3 } }], families: [] }) });
    await page.evaluate(async () => { (await import('/services/storageService.ts')).storageService.editFamilyTree = async () => { throw new Error('Test failure'); }; });
    await showOther(page);
    await shows(page, 'b\\.png');
    await expect(told(page)).toBeVisible();
    await expect(editorOf(page).getByRole('alert').filter({ hasText: 'portrait' })).toContainText('family tree');
  });

  test('leaving the photo before a question comes up changes nothing', async ({ page }) => {
    await joined(page, { a: { people: ['Anna'], faceTags: [tag('t1', 'Anna', { x: 1, y: 50 })] } });
    await page.goto('/');
    await tile(page, 'a').click();
    const before = await stored(page);
    let compare;
    await page.route('**/workers/duplicates.worker.ts*', async route => { await new Promise(resolve => { compare = resolve; }); await route.continue(); });
    await other(page).getByRole('button', { name: /^Show this one/ }).click();
    await expect.poll(() => Boolean(compare)).toBe(true);
    page.on('dialog', asked => asked.accept());
    await page.evaluate(() => history.back());
    await expect(editorOf(page)).toHaveCount(0);
    compare();
    // The question has nobody to answer it, so the work ends.
    await expect.poll(() => page.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsavedWork()), { timeout: 15000 }).toBe(false);
    expect(await stored(page)).toEqual(before);
  });

  test('without the present scan it goes on only if the owner says so', async ({ page }) => {
    await joined(page);
    await page.evaluate(async () => {
      const { storageService, ScanUnreadable } = await import('/services/storageService.ts'), show = storageService.showScan;
      storageService.showScan = async (archive, photo, id, match, options) => { if (!options?.keepUnreadable) throw new ScanUnreadable('lost'); return show.call(storageService, archive, photo, id, match, options); };
    });
    await other(page).getByRole('button', { name: /^Show this one/ }).click();
    await expect(question(page)).toContainText('missing or damaged', { timeout: 15000 });
    await button(question(page), 'Cancel').click();
    expect((await stored(page)).a.fileName).toBe('a.png');
    await other(page).getByRole('button', { name: /^Show this one/ }).click();
    await button(question(page), 'Go on').click();
    await expect(scans(page).getByRole('listitem').first()).toContainText('b.png');
  });

  test('a scan becomes a photo of its own', async ({ page }) => {
    await joined(page, { a: { location: 'Nitra' } });
    await other(page).getByRole('button', { name: /^Make it a photo of its own/ }).click();
    await expect(editorOf(page).getByRole('status').filter({ hasText: 'photo of its own' })).toBeVisible({ timeout: 15000 });
    await expect(scans(page)).toHaveCount(0);
    const photos = Object.values(await stored(page)).filter(({ fileName }) => fileName === 'b.png');
    expect(photos).toHaveLength(1);
    expect(photos[0]).toMatchObject({ location: 'Nitra', separateFrom: ['a'] });
    await button(editorOf(page), 'Close').click();
    await expect(tile(page, photos[0].id)).toBeVisible();
  });

  test('deleting asks first', async ({ page }) => {
    await joined(page);
    const before = await stored(page), remove = other(page).getByRole('button', { name: /^Delete this scan/ });
    page.once('dialog', async asked => { expect(asked.message()).toContain('b.png'); expect(asked.message()).toContain('cannot be undone'); expect(asked.message()).not.toContain('Text on the back'); await asked.dismiss(); });
    await remove.click();
    expect(await stored(page)).toEqual(before);
    // It fails once, is told, and can be repeated.
    await failOnce(page, 'saveResult');
    page.on('dialog', asked => asked.accept());
    await remove.click();
    await expect(editorOf(page).getByRole('alert')).toContainText('Nothing was lost');
    await button(editorOf(page), 'Try again').click();
    await expect(scans(page)).toHaveCount(0);
    await expect(editorOf(page).getByRole('status').filter({ hasText: 'deleted' })).toBeVisible();
    expect((await stored(page)).a.otherScans).toBeUndefined();
  });

  test('deleting a scan with file details says what stays and what goes', async ({ page }) => {
    await joined(page, { b: { fileDetails: { 'b-legacy-v1': { path: 'c/b.tif', back: 'Pre Evu' } } } });
    const ask = async (remove, text) => {
      let message;
      page.once('dialog', async asked => { message = asked.message(); await asked.dismiss(); });
      await other(page).getByRole('button', { name: remove }).click();
      expect(message).toContain(text);
    };
    await ask(/^Delete this scan/, '“Text on the back” stays with the photo; “Path on disk”, “Earlier scan number” and a “Print size” that differs from the shown scan are deleted with the scan.');
    await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' }); });
    await page.reload();
    page.once('dialog', async asked => { expect(asked.message()).toContain('„Text na rube“ zostane pri fotografii; „Cesta na disku“, „Číslo pôvodného skenu“ a „Formát fotky“, ktorý sa líši od zobrazeného skenu, sa odstránia so skenom.'); await asked.dismiss(); });
    await page.getByRole('button', { name: /^Odstrániť tento sken/ }).click();
  });

  test('a change of the scans that cannot reach something says that it may be the file details', async ({ page }) => {
    await joined(page);
    await page.evaluate(async () => {
      const { storageService, PictureUnavailable } = await import('/services/storageService.ts');
      storageService.deleteScan = async () => { throw new PictureUnavailable('offline'); };
    });
    page.on('dialog', asked => asked.accept());
    await other(page).getByRole('button', { name: /^Delete this scan/ }).click();
    await expect(editorOf(page).getByRole('alert')).toContainText('A picture or the file details cannot be reached right now, so this could not be finished. Nothing was lost.');
    expect(await page.evaluate(async () => (await import('/utils/duplicateTranslations.ts')).duplicateTranslations.sk.unavailable)).toContain('Obrázok alebo údaje zo súboru sa teraz nedajú načítať');
  });

  test('editors see the pictures without the buttons, relatives nothing', async ({ page, browser }) => {
    const { originalUrl } = cloudPhoto('x'), data = () => archive({ photos: { one: cloudPhoto('one', { description: 'Garden', otherScans: [{ id: 's', originalUrl, fileName: 'other.png', width: 30, height: 20 }] }) } });
    await openCloudApp(page, { role: 'editor', personId: 'me', data: data() });
    await page.goto('/?photo=one&edit');
    await expect(scans(page).getByRole('listitem')).toHaveCount(2);
    await expect(scans(page)).toContainText('30 × 20');
    await expect(scans(page).getByRole('button')).toHaveCount(0);
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin }), relative = await context.newPage();
    await openCloudApp(relative, { user: 'eva', role: 'relative', personId: 'cousin', data: data() });
    await relative.goto('/?photo=one&edit');
    await expect(relative.getByRole('dialog').first()).toBeVisible();
    await expect(relative.getByText('other.png')).toHaveCount(0);
    await expect(relative.getByRole('region', { name: 'Scans', exact: true })).toHaveCount(0);
    await context.close();
  });
});

test('portraits move with the picture, and one without a place shows the whole photo', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async PART => {
    const { movePortraits, portraitPlace } = await import('/utils/scanPlacement.ts');
    const match = { outer: 'first', frame: PART }, person = (id, avatarPhotoId, avatarCrop) => ({ id, name: id, avatarPhotoId, ...(avatarCrop ? { avatarCrop } : {}) });
    const tree = { rootId: 'a', families: [], people: [person('a', 'old', { x: 50, y: 50, zoom: 2 }), person('b', 'old', { x: 1, y: 50, zoom: 2 }), person('c', 'other', { x: 1, y: 1, zoom: 2 }), person('d', 'old')] };
    const moved = movePortraits(tree, 'old', 'new', portraitPlace({}, {}, match, 'first'));
    // The portrait was cut from an enhanced version that shows the right half of the scan.
    const enhanced = { restoredUrl: 'x', restoredFrame: { x: 50, y: 0, width: 50, height: 100 } };
    const from = movePortraits({ ...tree, people: [person('a', 'old', { x: 50, y: 50, zoom: 2 })] }, 'old', 'old', portraitPlace(enhanced, {}, null, 'first')).people[0].avatarCrop;
    return { moved: moved.people, again: movePortraits(moved, 'old', 'new', () => null) === moved, from };
  }, PART);
  expect(result.again).toBe(true);
  expect(result.moved.map(({ avatarPhotoId }) => avatarPhotoId)).toEqual(['new', 'new', 'other', 'new']);
  near(result.moved[0].avatarCrop, { x: 50, y: 48.8 });
  expect(result.moved[0].avatarCrop.zoom).toBeCloseTo(2 * Math.sqrt(0.88 * 0.86), 1);
  expect(result.moved[1].avatarCrop).toBeUndefined();
  expect(result.moved[2].avatarCrop).toEqual({ x: 1, y: 1, zoom: 2 });
  near(result.from, { x: 75, y: 50 });
});

test('the texts fit the number in both languages', async ({ page }) => {
  await page.goto('/');
  const said = await page.evaluate(async () => {
    const { duplicateTranslations } = await import('/utils/duplicateTranslations.ts');
    return ['en', 'sk'].map(language => [1, 2, 5].map(count => duplicateTranslations[language].rejectionsLost(count).split(' ').slice(0, 2).join(' ')));
  });
  const pairs = await page.evaluate(async () => { const { duplicateTranslations } = await import('/utils/duplicateTranslations.ts'); return [1, 2, 5].map(count => duplicateTranslations.sk.joiningPairs(count)); });
  expect(pairs).toEqual(['Spája sa 1 dvojica…', 'Spájajú sa 2 dvojice…', 'Spája sa 5 dvojíc…']);
  expect(said).toEqual([['1 note', '2 notes', '5 notes'], ['1 poznámka', '2 poznámky', '5 poznámok']]);
});

test.describe('joining in the cloud', () => {
  const link = path => `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(path)}?alt=media&token=token`;
  /** Two scans of one print, with notes, search data and files of their own. `portrait`: the family tree shows a face of the second one. */
  const openPair = async (page, { portrait = true, before, sizes = [/400 × \d+/, /300 × \d+/] } = {}) => {
    await page.goto('/');
    const version = await page.evaluate(async () => (await import('/utils/duplicateSearch.ts')).DUPLICATE_VERSION);
    const photos = {}, photoIndexes = {}, photoNotes = {}, contents = {}, faces = {};
    for (const [index, id] of ['one', 'two'].entries()) {
      const painted = await paintPhoto(page, { seed: 5, size: index ? 300 : 400, part: index ? PART : WHOLE });
      faces[id] = painted.faces;
      contents[`photos/${id}/original`] = Buffer.from(painted.url.split(',')[1], 'base64');
      const { notes: _notes, ...record } = cloudPhoto(id, { description: 'Garden', thumbnailUrl: painted.url, originalUrl: link(`photos/${id}/original`), originalRevision: `${id}-1` });
      photos[id] = record;
      photoNotes[id] = { notes: `Note ${id}` };
      photoIndexes[id] = { duplicateCheck: { version, originalRevision: `${id}-1`, copy: { width: 1, height: 1, data: 'AA==' }, matches: index ? [] : [{ photoId: 'two', similarity: 0.9, originalRevision: 'two-1', outer: 'first', frame: PART }] } };
    }
    const tree = structuredClone(TREE);
    if (portrait) Object.assign(tree.people[0], { avatarPhotoId: 'two', avatarCrop: { ...middle(faces.two[1]), zoom: 3 } });
    const opened = await openCloudApp(page, { role: 'owner', data: archive({ photos, photoIndexes, photoNotes, archive: { familyTree: tree } }), waitFor: false });
    for (const [name, body] of Object.entries(contents)) { opened.server.files.add(name); opened.server.contents.set(name, { type: 'image/jpeg', body }); }
    await before?.(opened);
    await page.goto('/?page=photos&edit&duplicates');
    await button(dialog(page), 'Same picture').click();
    for (const size of sizes) await expect(joining(page)).toContainText(size);
    return { ...opened, faces, contents };
  };
  const person = records => records.archive.familyTree.people[0];
  /** Saving the family tree takes until `treeAnswers()`. */
  const slowTree = page => page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), edit = storageService.editFamilyTree, answer = new Promise(resolve => { window.treeAnswers = resolve; });
    window.treeEdits = 0;
    storageService.editFamilyTree = async (...args) => { window.treeEdits++; args[1]?.progress?.(false); await answer; return edit.apply(storageService, args); };
  });

  test('the sizes are there while the pictures are still on their way, and nothing is started twice', async ({ page }) => {
    const started = [];
    // The pictures never arrive; the beginning of a file can be read.
    await page.route(url => url.hostname === 'firebasestorage.googleapis.com' && /original/.test(url.pathname), route => {
      if (route.request().resourceType() !== 'image') return route.fallback();
      started.push(route.request().url());
    });
    await openPair(page); // expects both sizes
    await expect(joining(page).getByRole('radio', { name: /one\.png/ })).toBeChecked(); // the larger one
    await expect(button(joining(page), 'Join photos')).not.toHaveAttribute('aria-disabled', 'true');
    await button(joining(page), 'Back').click();
    await button(dialog(page), 'Same picture').click();
    await expect(joining(page)).toContainText(/400 × \d+/);
    expect(started.length).toBe(new Set(started).size);
    expect(started).toHaveLength(2);
  });

  for (const damaged of [false, true]) test(`a scan that ${damaged ? 'is damaged after its beginning is not the better one, and' : 'cannot be loaded'} does not make the other one the better one`, async ({ page }) => {
    await openPair(page, { before: () => page.route(url => url.hostname === 'firebasestorage.googleapis.com' && decodeURIComponent(url.pathname).endsWith('photos/one/original'), route => damaged && route.request().resourceType() !== 'image' ? route.fallback() : route.abort()), sizes: [/This scan could not be loaded/, /300 × \d+/] });
    const join = button(joining(page), 'Join photos');
    await expect(joining(page).getByRole('group', { name: 'Which scan should be shown?' }).locator('input:checked')).toHaveCount(0);
    await expect(joining(page)).toContainText('Choose the scan that should be shown.');
    await expect(join).toHaveAttribute('aria-disabled', 'true');
    await joining(page).getByRole('radio', { name: /two\.png/ }).check();
    await expect(joining(page)).not.toContainText('Choose the scan that should be shown.');
    await expect(join).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('the cloud copies the scan itself: no picture goes through this device', async ({ page }) => {
    const moved = [];
    const { records, server, contents } = await openPair(page);
    server.copies = [];
    page.on('request', request => { const url = new URL(request.url()); if (url.hostname === 'firebasestorage.googleapis.com' && (request.method() === 'POST' || request.resourceType() !== 'image' && url.searchParams.get('alt') === 'media')) moved.push(`${request.method()} ${decodeURIComponent(url.pathname.split('/o/')[1] ?? url.searchParams.get('name'))}`); });
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('No photos are waiting', { timeout: 15000 });
    expect(server.copies).toEqual([{ photoId: 'one', original: 'photos/two/original' }]);
    // Only beginnings are read: for the size, and to see that the link of the copy opens.
    expect(moved.filter(item => !item.startsWith('GET photos/one/original-scan-'))).toEqual(['GET photos/two/original']);
    const copy = decodeURIComponent(new URL(records.photos.one.otherScans[0].originalUrl).pathname.split('/o/')[1]);
    expect(copy).toMatch(/^photos\/one\/original-scan-/);
    expect(server.contents.get(copy).body.equals(contents['photos/two/original'])).toBe(true);
    expect(records.photos.one.otherScans[0]).toMatchObject({ width: 300 });
    expect(Object.keys(records.photos)).toEqual(['one']);
  });

  test('everything of both photos is in one, and nothing of the other is left', async ({ page }) => {
    const { records, server, faces, contents } = await openPair(page);
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('No photos are waiting', { timeout: 15000 });
    expect(Object.keys(records.photos)).toEqual(['one']);
    expect(records.photos.one).toMatchObject({ mergedIds: ['two'], originalUrl: link('photos/one/original'), otherScans: [{ id: 'two-1', fileName: 'two.png', width: 300 }] });
    expect(records.photos.one.notes).toBeUndefined(); // they have a record of their own
    expect(records.photoNotes).toEqual({ one: expect.objectContaining({ notes: 'Note one\n\nNote two' }) });
    expect(Object.keys(records.photoIndexes)).toEqual(['one']);
    expect([...server.files].filter(name => name.startsWith('photos/two/'))).toEqual([]);
    const copy = decodeURIComponent(new URL(records.photos.one.otherScans[0].originalUrl).pathname.split('/o/')[1]);
    expect(copy).toMatch(/^photos\/one\//);
    expect(server.contents.get(copy).body.equals(contents['photos/two/original'])).toBe(true);
    expect(person(records).avatarPhotoId).toBe('one');
    near(person(records).avatarCrop, middle(faces.one[1]));
  });

  test('the other photo stays until the portrait is stored', async ({ page }) => {
    test.setTimeout(60000);
    const { records, faces } = await openPair(page);
    await slowTree(page);
    await button(joining(page), 'Join photos').click();
    await expect(joining(page).getByRole('alert')).toContainText('Nothing was lost', { timeout: 15000 });
    expect(Object.keys(records.photos)).toEqual(['one', 'two']);
    expect(person(records).avatarPhotoId).toBe('two');
    // The portrait still waits, though the page shows it already.
    await button(joining(page), 'Try again').click();
    await expect(joining(page).getByRole('button', { name: 'Try again', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
    await expect(joining(page).getByRole('alert')).toContainText('Nothing was lost');
    expect(Object.keys(records.photos)).toEqual(['one', 'two']);
    await page.evaluate(() => window.treeAnswers());
    await expect.poll(() => person(records).avatarPhotoId).toBe('one');
    await button(joining(page), 'Try again').click();
    await expect(dialog(page)).toContainText('No photos are waiting', { timeout: 15000 });
    expect(Object.keys(records.photos)).toEqual(['one']);
    expect(records.photos.one.otherScans).toHaveLength(1);
    expect(records.photoNotes.one.notes).toBe('Note one\n\nNote two');
    near(person(records).avatarCrop, middle(faces.one[1]));
    expect(await page.evaluate(() => window.treeEdits)).toBe(1);
  });

  test('without a portrait, a slow family tree does not matter', async ({ page }) => {
    const { records } = await openPair(page, { portrait: false });
    await slowTree(page);
    await button(joining(page), 'Join photos').click();
    await expect(dialog(page)).toContainText('No photos are waiting', { timeout: 15000 });
    expect(Object.keys(records.photos)).toEqual(['one']);
  });
});
