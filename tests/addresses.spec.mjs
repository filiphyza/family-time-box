import { test, expect } from '@playwright/test';
import { addressOf, archive, openCloudApp, photo as cloudPhoto, TREE as CLOUD_TREE } from './cloud-app.mjs';

const TREE = {
  rootId: 'me',
  people: [{ id: 'me', name: 'Ema Malá' }, { id: 'mum', name: 'Anna Malá', relationshipGender: 'female' }, { id: 'dad', name: 'Ján Malý', relationshipGender: 'male' }, { id: 'gran', name: 'Eva Stará' }],
  families: [{ id: 'f1', parentIds: ['mum', 'dad'], childIds: ['me'] }, { id: 'f2', parentIds: ['gran'], childIds: ['mum'] }],
};
const PHOTOS = [
  { id: 'p1', dateOfPhoto: '1950', location: 'Gbely', people: ['Anna Malá'] },
  { id: 'p2', dateOfPhoto: '1955', location: 'Skalica', people: ['Teta Mara'], unconfirmed: { date: true } },
  { id: 'p3', dateOfPhoto: '1960', location: 'Gbely', people: ['Ján Malý'], series: { id: 's1', name: 'Svadba' }, unconfirmed: { date: true } },
  { id: 'p4', dateOfPhoto: '1961', series: { id: 's1', name: 'Svadba' } },
];
const DOCUMENTS = [{ id: 'd1', pages: 3, description: 'Letter', location: 'Brno' }, { id: 'd2', pages: 1, description: 'Card' }];

/** Fills the archive, then opens `address`. */
const start = async (page, address = '', { language = 'en', settings = {} } = {}) => {
  await page.goto('/');
  await page.evaluate(async ({ PHOTOS, DOCUMENTS, TREE, language, settings }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local', groupSeries: false, ...settings });
    const canvas = document.createElement('canvas');
    canvas.width = 60; canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 60, 40);
    await storageService.saveFamilyTree(TREE);
    for (const photo of PHOTOS) await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1, description: photo.id, people: [], tags: [], faceTags: [], isRestoring: false, ...photo });
    for (const { pages: count, ...details } of DOCUMENTS) {
      const pages = [];
      for (let index = 0; index < count; index++) pages.push(await storageService.storeDocumentPage(details.id, canvas.toDataURL(), `${details.id}-${index + 1}.png`));
      await storageService.saveDocument({ uploadDate: 1, senders: [], recipients: [], date: '', location: '', notes: '', ...details, pages });
    }
  }, { PHOTOS, DOCUMENTS, TREE, language, settings });
  await page.goto(`/${address}`);
};
const query = page => new URL(page.url()).search;
const at = (page, expected) => expect.poll(() => query(page)).toBe(expected);
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const tile = (page, id) => page.locator(`[data-photo="${id}"]:visible`);
const tiles = page => page.locator('main .rk-tile:visible');
const tab = (page, name) => page.getByRole('link', { name, exact: true }).first();
const search = page => page.getByRole('searchbox').first();
const details = page => page.locator('#family-tree-details');
const message = (page, text) => page.getByRole('status').filter({ hasText: text });
const GONE = 'This link leads to something that is no longer in the archive.';

test('addresses are read and written the same way', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { parseRoute, formatRoute, routeLevels } = await import('/utils/route.ts');
    const same = ['?page=photos', '?page=photos&edit', '?page=documents&add', '?page=tree&chart=fan', '?page=upload', '?page=photos&uploaded=a1-b2', '?photo=a', '?photo=a&edit', '?photo=a&play', '?photo=a&review',
      '?series=s&photo=a&edit', '?document=d&p=3&edit', '?person=x&edit&chart=tree', '?page=photos&q=a+%26+b%2B&people=x,~1,@all.me&places=z&from=1950&to=1960&settings=people', '?page=photos&edit&rescan', '?photo=a&rescan', '?page=photos&missing=date,person&rescan', '?photo=a&missing=place', '?page=photos&duplicates', '?series=s&edit&duplicates'];
    return {
      changed: same.filter(address => formatRoute(parseRoute(address)) !== address),
      nothing: ['', '?apiKey=x&mode=signIn&oobCode=1&lang=en', '?page=else', '?from=19', '?utm=1'].filter(address => parseRoute(address) !== null),
      page: [parseRoute('?document=d&p=-4').p, parseRoute('?document=d&p=x').p],
      rescan: ['?rescan', '?page=documents&rescan', '?page=documents&q=a&rescan'].map(address => formatRoute(parseRoute(address))), // documents have no such filter
      duplicates: ['?duplicates', '?photo=a&duplicates', '?page=documents&duplicates'].map(address => formatRoute(parseRoute(address))),
      levels: routeLevels(parseRoute('?page=photos&duplicates')),
    };
  });
  expect(result).toEqual({ changed: [], nothing: [], page: [1, 1], rescan: ['?page=photos&rescan', '?page=documents', '?page=documents&q=a'],
    duplicates: ['?page=photos&duplicates', '?photo=a', '?page=documents'], levels: ['photos', 'duplicates'] });
});

test('each address opens its page, object and mode', async ({ page }) => {
  test.slow();
  await start(page);
  for (const [address, shown] of [
    ['?page=documents', () => page.getByRole('heading', { name: 'Documents', exact: true })],
    ['?page=documents&edit', () => page.getByRole('switch', { checked: true })],
    ['?page=documents&add', () => page.getByRole('heading', { name: 'Add a document' }).or(page.locator('input[type=file]')).first()],
    ['?page=upload', () => page.getByRole('heading', { name: 'Upload', exact: false }).first()],
    ['?page=tree&chart=fan', () => page.locator('[data-chart-view="fan"]')],
    ['?photo=p2', () => dialog(page, 'Photo viewer')],
    ['?photo=p2&edit', () => page.getByRole('button', { name: 'Delete photo' }).first()],
    ['?photo=p2&play', () => dialog(page, 'Slideshow')],
    ['?photo=p2&review', () => page.getByRole('region', { name: 'Review', exact: true })],
    ['?series=s1', () => page.getByRole('heading', { name: 'Svadba', exact: true })],
    ['?document=d1&p=3', () => dialog(page, 'Document viewer').getByLabel('Page position', { exact: true }).filter({ hasText: /^3/ })],
    ['?document=d1&edit', () => dialog(page, 'Document details')],
    ['?person=dad&chart=tree', () => details(page).getByRole('heading', { name: /Ján Malý/ })],
    ['?person=dad&edit&chart=tree', () => details(page).getByRole('form', { name: 'Edit details' })],
    ['?page=photos&settings=storage', () => dialog(page, 'Configuration').getByRole('button', { name: 'Data Storage' })],
  ]) {
    await page.goto(`/${address}`);
    await expect(shown(), address).toBeVisible();
    await page.waitForTimeout(500); // it must also stay
    await expect(shown(), address).toBeVisible();
    expect(query(page), address).toBe(address);
  }
});

test('the plain address stays plain and opens in edit mode', async ({ page }) => {
  await start(page);
  await expect(tiles(page)).toHaveCount(4);
  await expect(page.getByRole('switch')).toBeChecked();
  expect(query(page)).toBe('');
  await page.getByRole('switch').click();
  await at(page, '?page=photos');
  await page.reload();
  await expect(page.getByRole('switch')).not.toBeChecked();
  await page.getByRole('switch').click();
  await at(page, '');
});

test('opening adds one Back step, looking on does not, and Back and Forward work', async ({ page }) => {
  await start(page);
  await tile(page, 'p1').click();
  await at(page, '?photo=p1&edit');
  await expect(page.getByRole('button', { name: 'Delete photo' }).first()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await at(page, '?photo=p2&edit');
  await page.goBack();
  await at(page, '');
  await expect(page.getByRole('button', { name: 'Delete photo' })).toHaveCount(0);
  await page.goForward();
  await at(page, '?photo=p2&edit');
  await expect(page.getByRole('button', { name: 'Delete photo' }).first()).toBeVisible();
  // Closing goes back as well: no step is left over.
  await page.keyboard.press('Escape');
  await at(page, '');
  await tab(page, 'Documents').click();
  await at(page, '?page=documents&edit');
  await page.getByRole('link', { name: /Letter/ }).click();
  await at(page, '?document=d1&edit');
  await page.goBack();
  await at(page, '?page=documents&edit');
  await expect(dialog(page, 'Document details')).toHaveCount(0);
  await page.goBack();
  await at(page, '');
  await expect(tiles(page)).toHaveCount(4);
});

test('Forward that arrives between a render and its effects is followed, not taken back', async ({ page }) => {
  await start(page);
  await expect(tiles(page)).toHaveCount(4);
  await page.addInitScript(() => {
    window.steps = [];
    const seen = new MutationObserver(() => { // right after the render that shows the archive
      if (!document.querySelector('main [data-photo="p1"]')) return;
      seen.disconnect();
      history.go = step => { window.steps.push(step); };
      history.replaceState({ ftb: { at: 1, below: ['photos'] } }, '', '/?photo=p1&edit');
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    });
    seen.observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Delete photo' }).first()).toBeVisible();
  await at(page, '?photo=p1&edit');
  expect(await page.evaluate(() => window.steps)).toEqual([]);
});

test('Back out of the viewer keeps the edit mode chosen in it', async ({ page }) => {
  await start(page, '?page=photos');
  await tile(page, 'p1').click();
  await at(page, '?photo=p1');
  await dialog(page, 'Photo viewer').getByRole('button', { name: 'Enhance / Edit' }).click();
  await at(page, '?photo=p1&edit');
  await page.goBack();
  await expect(page.getByRole('switch')).toBeChecked();
  await at(page, '');
});

test('closing something opened from a link stays in the app', async ({ page }) => {
  await start(page, '?photo=p1');
  await expect(dialog(page, 'Photo viewer')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tiles(page)).toHaveCount(4);
  await at(page, '?page=photos');
});

test('a series: open, a photo in it, back out step by step', async ({ page }) => {
  await start(page, '', { settings: { groupSeries: true } });
  await page.locator('[data-series="s1"]').click();
  await at(page, '?series=s1&edit');
  await tile(page, 'p4').click();
  await at(page, '?series=s1&photo=p4&edit');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Delete photo' }).first()).toBeVisible();
  await page.goBack();
  await at(page, '?series=s1&edit');
  await expect(tiles(page)).toHaveCount(2);
  await page.goBack();
  await at(page, '');
  await expect(page.locator('[data-series="s1"]')).toBeVisible();
});

test('people in the tree: choosing, moving on, the form, back', async ({ page }) => {
  await start(page, '?page=tree&chart=tree');
  const card = name => page.getByRole('button', { name: `Select ${name}`, exact: true });
  await card('Anna Malá').click();
  await at(page, '?person=mum&chart=tree');
  await card('Ján Malý').click();
  await at(page, '?person=dad&chart=tree');
  await details(page).getByRole('button', { name: 'Edit details' }).click();
  await at(page, '?person=dad&edit&chart=tree');
  await page.goBack(); // nothing was changed: no question
  await at(page, '?page=tree&chart=tree');
  await expect(details(page).getByRole('form')).toHaveCount(0);
  await page.goForward();
  await expect(details(page).getByRole('form', { name: 'Edit details' })).toBeVisible();
  await expect(details(page).getByLabel('First name', { exact: true })).toHaveValue('Ján');
});

test('Forward right after Back is followed in the tree', async ({ page }) => {
  await start(page, '?page=tree&chart=tree');
  await page.getByRole('button', { name: 'Select Ján Malý', exact: true }).click();
  await at(page, '?person=dad&chart=tree');
  const lost = await page.evaluate(async () => {
    const wait = ms => new Promise(done => setTimeout(done, ms));
    let lost = 0;
    for (let round = 0; round < 24; round++) {
      const back = new Promise(done => window.addEventListener('popstate', done, { once: true }));
      history.back();
      await back;
      if (round % 6) await wait(round % 6 * 3);
      history.forward();
      await wait(300);
      if (location.search !== '?person=dad&chart=tree' || !document.querySelector('#family-tree-details')?.textContent.includes('Ján')) {
        lost++;
        if (location.search !== '?person=dad&chart=tree') { history.forward(); await wait(500); }
      }
    }
    return lost;
  });
  expect(lost).toBe(0);
});

test('Back asks before it drops a changed person form', async ({ page }) => {
  await start(page, '?page=tree&chart=tree');
  await page.getByRole('button', { name: 'Select Ján Malý', exact: true }).click();
  await details(page).getByRole('button', { name: 'Edit details' }).click();
  await at(page, '?person=dad&edit&chart=tree');
  await details(page).getByLabel('First name', { exact: true }).fill('Janko');
  const questions = [];
  let answer = false;
  page.on('dialog', async box => { questions.push(box.message()); await (answer ? box.accept() : box.dismiss()); });
  await page.evaluate(() => history.back());
  await expect.poll(() => questions.length).toBe(1);
  await at(page, '?person=dad&edit&chart=tree');
  await expect(details(page).getByLabel('First name', { exact: true })).toHaveValue('Janko');
  answer = true;
  await page.evaluate(() => history.back());
  await at(page, '?page=tree&chart=tree');
  expect(questions).toEqual(Array(2).fill('Leave without saving? What you changed here will be lost.'));
});

test('Settings: tabs, Back closes, changes are asked about', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await at(page, '?page=photos&edit&settings=general');
  await dialog(page, 'Configuration').getByRole('button', { name: 'Data Storage', exact: true }).click();
  await at(page, '?page=photos&edit&settings=storage');
  await page.goBack();
  await expect(dialog(page, 'Configuration')).toHaveCount(0);
  await at(page, '');
  await expect(tiles(page)).toHaveCount(4);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await dialog(page, 'Configuration').getByRole('radio', { name: /automatically/ }).check();
  let asked = 0;
  page.on('dialog', box => { asked++; void box.dismiss(); });
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toBe(1);
  await expect(dialog(page, 'Configuration').getByRole('radio', { name: /automatically/ })).toBeChecked();
});

test('Back closes a dialog first and stays', async ({ page }) => {
  await start(page, '?page=tree&chart=tree');
  await page.getByRole('button', { name: 'Select Ján Malý', exact: true }).click();
  await at(page, '?person=dad&chart=tree');
  await details(page).getByRole('button', { name: 'Add parent' }).click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await at(page, '?person=dad&chart=tree');
  await page.goBack();
  await at(page, '?page=tree&chart=tree');
});

test('search and filters are in the address, as ids', async ({ page }) => {
  await start(page, '?page=photos');
  await search(page).fill('p');
  await at(page, '?page=photos&q=p');
  await search(page).fill('');
  await page.getByRole('button', { name: 'All people', exact: true }).click();
  await page.getByRole('checkbox', { name: /Ján Malý/ }).check();
  await page.getByRole('checkbox', { name: /Teta Mara/ }).check();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'All places', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Gbely' }).check();
  await page.getByRole('checkbox', { name: 'Skalica' }).check();
  await page.keyboard.press('Escape');
  await page.getByLabel('From year').first().fill('1952');
  await expect.poll(() => query(page)).toMatch(/^\?page=photos&people=dad,~[a-z0-9]+&places=[a-z0-9]+,[a-z0-9]+&from=1952$/);
  expect(decodeURIComponent(query(page))).not.toMatch(/Mara|Mal|Gbely|Skalica/i);
  await expect(tiles(page)).toHaveCount(2);
  await page.reload();
  await expect(tiles(page)).toHaveCount(2);
  await expect(page.getByLabel('From year').first()).toHaveValue('1952');
  // A photo opened from here moves among the found photos, also after a reload.
  await tile(page, 'p2').click();
  await expect.poll(() => query(page)).toMatch(/^\?photo=p2&people=/);
  await page.reload();
  await expect(dialog(page, 'Photo viewer')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => query(page)).toMatch(/^\?photo=p3&/);
  await page.goBack();
  await expect(tiles(page)).toHaveCount(2);
  // One step for the page, however much was typed.
  await page.getByRole('button', { name: 'Reset all filters' }).click();
  await at(page, '?page=photos');
});

test('fast typing writes the address only now and then, and the last text wins', async ({ page }) => {
  await start(page, '?page=photos');
  await expect(tiles(page)).toHaveCount(4);
  await page.evaluate(() => { window.writes = 0; const own = history.replaceState.bind(history); history.replaceState = (...rest) => { window.writes++; own(...rest); }; });
  await search(page).pressSequentially('something long to look for', { delay: 20 });
  await at(page, '?page=photos&q=something+long+to+look+for');
  expect(await page.evaluate(() => window.writes)).toBeLessThan(8);
  const steps = await page.evaluate(() => history.length);
  await search(page).fill('p1');
  await at(page, '?page=photos&q=p1');
  expect(await page.evaluate(() => history.length)).toBe(steps);
});

test('a family group is one id that means the same people to everybody', async ({ page }) => {
  await start(page, '?page=photos');
  await page.getByRole('button', { name: 'All people', exact: true }).click();
  await page.getByRole('checkbox', { name: /My mother's family/ }).check();
  await at(page, '?page=photos&people=@mother.me');
  await expect(tiles(page)).toHaveCount(1);
  const seen = await page.evaluate(async tree => {
    const { filtersFromIds } = await import('/utils/filterIds.ts');
    const { getFamilyGroups } = await import('/utils/familyRelationships.ts');
    const { viewedFrom } = await import('/utils/roles.ts');
    const groupsOf = id => getFamilyGroups(viewedFrom(tree, id)).groups.map(group => ({ key: group.key, members: group.members.map(member => `id:${member}`) }));
    return filtersFromIds({ q: '', people: ['@mother.me'], places: [], from: '', to: '' }, { people: [], places: [], viewerId: 'dad', groupsOf }).filters.people.sort();
  }, TREE);
  expect(seen).toEqual(['id:gran', 'id:mum']);
});

test('documents have their own search and filters', async ({ page }) => {
  await start(page, '?page=documents&q=Letter');
  await expect(tiles(page)).toHaveCount(1);
  await expect(search(page)).toHaveValue('Letter');
  await tab(page, 'Photos').click();
  await at(page, '?page=photos');
  await expect(tiles(page)).toHaveCount(4);
  await page.goBack();
  await at(page, '?page=documents&q=Letter');
  await expect(tiles(page)).toHaveCount(1);
});

test('what is gone is said, in both languages', async ({ page }) => {
  await start(page, '?photo=nobody');
  await expect(message(page, GONE)).toBeVisible();
  await at(page, '?page=photos');
  for (const address of ['?document=x', '?person=x&chart=tree', '?series=x']) {
    await page.goto(`/${address}`);
    await expect(message(page, GONE), address).toBeVisible();
  }
  await page.goto('/?page=photos&people=nobody,dad&places=zz');
  await expect(message(page, 'Some of the filters in this link no longer exist and were left out.')).toBeVisible();
  await at(page, '?page=photos&people=dad');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' });
  });
  await page.goto('/?photo=nobody');
  await expect(message(page, 'Odkaz vedie na niečo, čo už v archíve nie je.')).toBeVisible();
});

test('photos and pages are real links', async ({ page, context }) => {
  await start(page, '?page=photos');
  await expect(tile(page, 'p1')).toHaveAttribute('href', '?photo=p1');
  await expect(tab(page, 'Family tree')).toHaveAttribute('href', '?page=tree');
  const [opened] = await Promise.all([context.waitForEvent('page'), tile(page, 'p1').click({ modifiers: ['ControlOrMeta'] })]);
  await expect(dialog(opened, 'Photo viewer')).toBeVisible();
  await expect(dialog(page, 'Photo viewer')).toHaveCount(0);
  // While selecting they are switches, for the mouse and the space bar.
  await page.getByRole('switch').click();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await tile(page, 'p1').click();
  await expect(tile(page, 'p1')).toHaveAttribute('aria-pressed', 'true');
  await tile(page, 'p1').press(' ');
  await expect(tile(page, 'p1')).toHaveAttribute('aria-pressed', 'false');
});

test('closing goes to the page beneath, not over other pages to an earlier visit', async ({ page }) => {
  await start(page, '', { settings: { groupSeries: true } });
  await page.locator('[data-series="s1"]').click();
  await at(page, '?series=s1&edit');
  await tab(page, 'Documents').click();
  await at(page, '?page=documents&edit');
  await tab(page, 'Photos').click();
  await at(page, '?series=s1&edit');
  await tab(page, 'Photos').click(); // closes the series
  await at(page, '');
  await page.waitForTimeout(300);
  await page.goBack();
  await at(page, '?page=documents&edit');
});

/** Changes how the app reads the archive, from the next time the page opens. */
const change = (page, code) => page.route('**/services/storageService.ts*', async route => {
  const response = await route.fetch();
  await route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'cache-control': 'no-store' }, body: `${await response.text()}\n${code}` });
});

test('filters by people wait for a family tree that cannot be read', async ({ page }) => {
  await start(page);
  await change(page, "storageService.loadFamilyTree = async () => { throw new Error('unreadable'); };");
  await page.goto('/?page=photos&edit&people=mum');
  await expect(message(page, 'The filters in this link cannot be used')).toBeVisible();
  await expect(tiles(page)).toHaveCount(4);
  await at(page, '?page=photos&edit&people=mum');
  await page.unroute('**/services/storageService.ts*');
  await page.reload();
  await expect(tiles(page)).toHaveCount(1);
  await at(page, '?page=photos&edit&people=mum');
});

test('a search typed while a link waits is kept, with the rest of the link', async ({ page }) => {
  await start(page);
  await change(page, 'const read = storageService.loadPhotos.bind(storageService); storageService.loadPhotos = async () => { await new Promise(done => { window.readPhotos = done; }); return read(); };');
  await page.goto('/?page=photos&q=p1');
  await search(page).fill('p3');
  await page.evaluate(() => window.readPhotos());
  await at(page, '?page=photos&q=p3');
  await expect(tiles(page)).toHaveCount(1);
});

test('what is done while a link waits for the documents is kept', async ({ page }) => {
  await start(page);
  await change(page, 'const read = storageService.loadDocuments.bind(storageService); storageService.loadDocuments = async () => { await new Promise(done => { window.readDocuments = done; }); return read(); };');
  await page.goto('/?document=d1&edit');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await dialog(page, 'Configuration').getByRole('radio', { name: /automatically/ }).check();
  await page.evaluate(() => window.readDocuments());
  await at(page, '?document=d1&edit&settings=general');
  await expect(dialog(page, 'Configuration').getByRole('radio', { name: /automatically/ })).toBeChecked();
});

test.describe('the hosted archive', () => {
  const data = () => archive({ photos: { one: cloudPhoto('one', { description: 'Garden' }), two: cloudPhoto('two', { description: 'Lake' }) }, archive: { familyTree: structuredClone(CLOUD_TREE), treeSuggestions: { suggestions: [] } } });

  test('a relative who gets an edit link sees the photo', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: data() });
    for (const address of ['?photo=two&edit', '?photo=two&review']) {
      await page.goto(`/${address}`);
      await expect(dialog(page, 'Photo viewer')).toBeVisible();
      await at(page, '?photo=two');
    }
    await page.goto('/?page=upload');
    await expect(tiles(page)).toHaveCount(2);
    await at(page, '');
  });

  test('a link opened signed out leads to the photo after signing in by email', async ({ page }) => {
    const { server } = await openCloudApp(page, { user: null, waitFor: false, role: 'relative', personId: 'mother', data: data() });
    await page.goto('/?photo=two');
    await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(addressOf('mum'));
    await page.getByRole('button', { name: 'Email me a link', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('We sent a link');
    await page.goto(server.openLink(server.links.at(-1)));
    await expect(dialog(page, 'Photo viewer')).toBeVisible();
    await at(page, '?photo=two');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Sign out/ }).click();
    await expect(page.getByRole('button', { name: 'Email me a link', exact: true })).toBeVisible();
    await at(page, '');
  });

  test('the next person does not start where the one before was', async ({ page }) => {
    const { server } = await openCloudApp(page, { role: 'relative', personId: 'me', data: data() });
    await search(page).fill('Lake');
    await at(page, '?page=photos&q=Lake');
    await tab(page, 'Family tree').click();
    await page.getByRole('button', { name: /^Select Father/ }).click();
    await expect.poll(() => query(page)).toContain('person=father');
    await page.getByRole('button', { name: /^Sign out/ }).click();
    const email = page.getByRole('textbox', { name: 'Email address', exact: true });
    await expect(email).toBeVisible();
    await page.waitForTimeout(600); // longer than an address waits to be written
    await at(page, '');
    await email.fill(addressOf('mum'));
    await page.getByRole('button', { name: 'Email me a link', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('We sent a link');
    // In this very page, so that what it still remembers would show.
    await page.evaluate(link => { history.replaceState(history.state, '', link); }, new URL(server.openLink(server.links.at(-1)), 'http://x').search);
    await page.reload();
    await expect(tiles(page)).toHaveCount(2);
    await at(page, '');
  });

  test('a sign-in link from the bare address does not lead where an older one would have', async ({ page }) => {
    const { server } = await openCloudApp(page, { user: null, waitFor: false, role: 'relative', personId: 'mother', data: data() });
    for (const address of ['/?photo=two', '/']) {
      await page.goto(address);
      await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(addressOf('mum'));
      await page.getByRole('button', { name: 'Email me a link', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('We sent a link');
    }
    await page.goto(server.openLink(server.links.at(-1)));
    await expect(tiles(page)).toHaveCount(2);
    await at(page, '');
  });
});
