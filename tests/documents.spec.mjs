import { test, expect } from '@playwright/test';
import UTIF from 'utif2';

const COLORS = ['#b33', '#3b3', '#33b', '#bb3', '#3bb', '#b3b'];
const TREE = { rootId: 'a', families: [], people: [{ id: 'a', name: 'Anna Malá', descriptionName: 'Grandma Anna' }, { id: 'j', name: 'Ján Malý', birthDate: '1930' }] };

/** Documents as `{ id, pages: 3, ...details }`, stored the way the app stores them. */
const seed = async (page, documents, { language = 'en', tree = TREE } = {}) => {
  await page.goto('/');
  await page.evaluate(async ({ documents, language, tree, COLORS }) => {
    localStorage.setItem('ancestry-lens-gemini-key', 'test-key');
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    await storageService.saveFamilyTree(tree);
    for (const [order, { pages: count, ...details }] of documents.entries()) {
      const pages = [];
      for (let index = 0; index < count; index++) {
        const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 420;
        const context = canvas.getContext('2d'); context.fillStyle = COLORS[index]; context.fillRect(0, 0, 300, 420);
        pages.push(await storageService.storeDocumentPage(details.id, canvas.toDataURL(), `${details.id}-${index + 1}.png`));
      }
      await storageService.saveDocument({ uploadDate: 100 - order, senders: [], recipients: [], date: '', location: '', description: details.id, notes: '', ...details, pages });
    }
  }, { documents, language, tree, COLORS });
  await page.reload();
  await page.getByRole('button', { name: language === 'sk' ? 'Dokumenty' : 'Documents', exact: true }).first().click();
};
const stored = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadDocuments()).find(document => document.id === id);
}, id);
const order = async (page, id) => (await stored(page, id)).pages.map(item => item.fileName);
const png = (page, color = '#777') => page.evaluate(color => {
  const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 420;
  const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 300, 420);
  return canvas.toDataURL().split(',')[1];
}, color).then(data => Buffer.from(data, 'base64'));
const tile = (page, description) => page.getByRole('button', { name: new RegExp(description) });
const editor = page => page.getByRole('dialog', { name: 'Document details', exact: true });
const viewer = page => page.getByRole('dialog', { name: 'Document viewer', exact: true });
const position = scope => scope.getByLabel('Page position', { exact: true });
/** The page actually in view, not only the counter. */
const pageInView = scope => scope.locator('.doc-scroll').evaluate(element => [...element.querySelectorAll('[data-page]')].findIndex(figure => Math.abs(figure.offsetTop - element.scrollTop) < 4) + 1);

test('files added together become one document in name order, ready for its details', async ({ page }) => {
  await seed(page, []);
  await expect(page.getByRole('heading', { name: 'No documents found.' })).toBeVisible();
  await page.getByRole('button', { name: 'Add document', exact: true }).first().click();
  const files = [];
  for (const name of ['list 10.png', 'list 2.png', 'list 1.png']) files.push({ name, mimeType: 'image/png', buffer: await png(page) });
  await page.locator('input[type=file]').setInputFiles([...files, { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('nope') }]);
  await expect(editor(page)).toBeVisible();
  await expect(editor(page).getByRole('list', { name: 'Pages' }).getByRole('listitem')).toHaveCount(3);

  for (const [group, name] of [['Authors', 'Anna Malá'], ['Authors', 'Ján Malý'], ['Recipients', 'Teta Eva']]) {
    const input = editor(page).getByRole('group', { name: group, exact: true }).getByRole('combobox');
    await input.fill(name); await input.press('Enter');
  }
  await editor(page).getByRole('textbox', { name: 'Name', exact: true }).fill('Žatva 1955');
  await editor(page).getByLabel('Date precision', { exact: true }).selectOption('year');
  await editor(page).getByLabel('Date year', { exact: true }).fill('1955');
  await editor(page).getByRole('textbox', { name: 'Description', exact: true }).fill('A letter about the harvest');
  await editor(page).getByRole('textbox', { name: 'Internal notes', exact: true }).fill('found in the attic'); await editor(page).getByRole('textbox', { name: 'Internal notes', exact: true }).blur();
  await expect.poll(async () => (await stored(page, (await page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadDocuments())[0].id))))?.notes).toBe('found in the attic');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alert')).toContainText('broken.png');
  await expect(tile(page, 'Žatva')).toContainText('1955');
  await expect(tile(page, 'Žatva')).toContainText('Anna Malá, Ján Malý → Teta Eva');

  await page.reload();
  await page.getByRole('button', { name: 'Documents', exact: true }).first().click();
  const saved = await page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadDocuments())[0]);
  expect(saved.pages.map(item => item.fileName)).toEqual(['list 1.png', 'list 2.png', 'list 10.png']);
  expect(saved).toMatchObject({ name: 'Žatva 1955', date: '1955', senders: [{ name: 'Anna Malá', personId: 'a' }, { name: 'Ján Malý', personId: 'j' }], recipients: [{ name: 'Teta Eva' }] });
  // Search and the people filter look at senders and recipients.
  await page.getByPlaceholder('Search documents, people, places...').fill('zatva');
  await expect(tile(page, 'Žatva')).toBeVisible();
  await page.getByPlaceholder('Search documents, people, places...').fill('nobody');
  await expect(tile(page, 'Žatva')).toHaveCount(0);
});

test('the name leads the card and the viewer, and older documents without one still open', async ({ page }) => {
  await seed(page, [{ id: 'named', pages: 1, name: 'List z frontu', date: '1944', description: 'Words from the front' }, { id: 'unnamed', pages: 1, date: '1950' }]);
  await expect(tile(page, 'List z frontu')).toContainText('Words from the front');
  await tile(page, 'unnamed').click();
  await expect(editor(page).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('');
  await page.keyboard.press('Escape');
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).click();
  await tile(page, 'List z frontu').click();
  await expect(viewer(page).getByRole('heading', { level: 2 })).toHaveText('List z frontu');
  await expect(viewer(page)).toContainText('1944');
  await page.keyboard.press('Escape');
  await tile(page, 'unnamed').click();
  await expect(viewer(page).getByRole('heading', { level: 2 })).toHaveText('1950');
});

test('several people can be picked in a row without the list closing', async ({ page }) => {
  await seed(page, [{ id: 'letter', pages: 1 }]);
  await tile(page, 'letter').click();
  const senders = editor(page).getByRole('group', { name: 'Authors', exact: true });
  await senders.getByRole('combobox').click();
  await senders.getByRole('option', { name: /Anna Malá/ }).click();
  await senders.getByRole('option', { name: /Ján Malý/ }).click();
  await expect.poll(async () => (await stored(page, 'letter')).senders.map(person => person.personId)).toEqual(['a', 'j']);
  await senders.getByRole('button', { name: /^Remove: Anna/ }).click();
  await senders.getByRole('button', { name: /^Unconfirmed: Ján/ }).click();
  await expect.poll(async () => (await stored(page, 'letter')).senders).toEqual([{ name: 'Ján Malý', personId: 'j', unconfirmed: true }]);
});

test('every page of a TIFF becomes a page', async ({ page }) => {
  await seed(page, []);
  const [width, height] = [40, 60];
  const pages = [[200, 0, 0], [0, 200, 0]].map(color => { const rgba = new Uint8Array(width * height * 4); for (let i = 0; i < rgba.length; i += 4) rgba.set([...color, 255], i); return rgba; });
  // Two image directories in one file.
  const ifds = pages.map((_, index) => ({ t256: [width], t257: [height], t258: [8, 8, 8, 8], t259: [1], t262: [2], t273: [1000 + index * width * height * 4], t277: [4], t278: [height], t279: [width * height * 4], t284: [1], t338: [1] }));
  const header = new Uint8Array(UTIF.encode(ifds));
  const file = new Uint8Array(1000 + 2 * width * height * 4); file.set(header); pages.forEach((rgba, index) => file.set(rgba, 1000 + index * rgba.length));
  await page.getByRole('button', { name: 'Add document', exact: true }).first().click();
  await page.locator('input[type=file]').setInputFiles({ name: 'scan.tif', mimeType: 'image/tiff', buffer: Buffer.from(file) });
  await expect(editor(page).getByRole('list', { name: 'Pages' }).getByRole('listitem')).toHaveCount(2);
});

test('pages are added, removed and reordered by dragging or with the arrows', async ({ page }) => {
  await seed(page, [{ id: 'letter', pages: 3 }]);
  await tile(page, 'letter').click();
  const items = editor(page).getByRole('list', { name: 'Pages' }).getByRole('listitem');
  await editor(page).getByRole('button', { name: 'Move page later: 1', exact: true }).click();
  await expect.poll(() => order(page, 'letter')).toEqual(['letter-2.png', 'letter-1.png', 'letter-3.png']);
  await editor(page).getByRole('button', { name: 'Move page earlier: 3', exact: true }).click();
  await expect.poll(() => order(page, 'letter')).toEqual(['letter-2.png', 'letter-3.png', 'letter-1.png']);
  // Drop on the left half of the first page: it lands before it.
  await items.nth(2).dragTo(items.nth(0), { targetPosition: { x: 10, y: 50 } });
  await expect.poll(() => order(page, 'letter')).toEqual(['letter-1.png', 'letter-2.png', 'letter-3.png']);
  await items.nth(0).dragTo(items.nth(2), { targetPosition: { x: 90, y: 50 } });
  await expect.poll(() => order(page, 'letter')).toEqual(['letter-2.png', 'letter-3.png', 'letter-1.png']);

  await editor(page).getByLabel('Add pages', { exact: true }).setInputFiles({ name: 'extra.png', mimeType: 'image/png', buffer: await png(page) });
  await expect(items).toHaveCount(4);
  page.once('dialog', dialog => dialog.dismiss());
  await editor(page).getByRole('button', { name: 'Remove page: 1', exact: true }).click();
  await expect(items).toHaveCount(4);
  const images = () => page.evaluate(() => new Promise(resolve => { const open = indexedDB.open('ancestry-lens-documents'); open.onsuccess = () => { const count = open.result.transaction('images').objectStore('images').count(); count.onsuccess = () => { open.result.close(); resolve(count.result); }; }; }));
  expect(await images()).toBe(8);
  page.on('dialog', dialog => dialog.accept());
  await editor(page).getByRole('button', { name: 'Remove page: 1', exact: true }).click();
  await expect.poll(() => order(page, 'letter')).toEqual(['letter-3.png', 'letter-1.png', 'extra.png']);
  await expect.poll(images).toBe(6); // the removed scan does not linger
  for (let left = 3; left > 1; left--) { await editor(page).getByRole('button', { name: 'Remove page: 1', exact: true }).click(); await expect(items).toHaveCount(left - 1); }
  await expect(editor(page).getByRole('button', { name: 'Remove page: 1', exact: true })).toBeDisabled();

  await editor(page).getByRole('button', { name: 'Delete document', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No documents found.' })).toBeVisible();
  await expect.poll(images).toBe(0);
});

test('view mode: pages go down, documents go sideways', async ({ page }) => {
  await seed(page, [{ id: 'first', pages: 4, date: '1950', notes: 'secret note' }, { id: 'second', pages: 1, date: '1960' }]);
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).click();
  await tile(page, 'first').click();
  await expect(viewer(page)).toContainText('1950');
  await expect(viewer(page)).not.toContainText('secret note');
  await expect(position(viewer(page))).toHaveText('1 / 4');
  await page.keyboard.press('ArrowDown');
  await expect(position(viewer(page))).toHaveText('2 / 4');
  await expect.poll(() => pageInView(viewer(page))).toBe(2);
  await page.keyboard.press('PageDown'); await page.keyboard.press('PageDown'); // faster than the scroll
  await expect(position(viewer(page))).toHaveText('4 / 4');
  await expect.poll(() => pageInView(viewer(page))).toBe(4);
  await page.keyboard.press('ArrowDown'); // the last page does not lead to the next document
  await expect(position(viewer(page))).toHaveText('4 / 4');
  await viewer(page).getByRole('button', { name: 'Go to page 2', exact: true }).click();
  await expect.poll(() => pageInView(viewer(page))).toBe(2);
  await page.waitForTimeout(800);
  await viewer(page).locator('.doc-scroll').hover();
  await page.mouse.wheel(0, 500);
  await expect(position(viewer(page))).toHaveText('3 / 4');
  // Reading size keeps the page, and the page keys still work.
  await viewer(page).getByRole('button', { name: 'Fit width, for reading' }).click();
  await expect(position(viewer(page))).toHaveText('3 / 4');
  await page.keyboard.press('PageUp');
  await expect(position(viewer(page))).toHaveText('2 / 4');

  await page.keyboard.press('ArrowRight');
  await expect(viewer(page)).toContainText('1960');
  await expect(viewer(page).getByLabel('Document position')).toHaveText('2 / 2');
  await expect(position(viewer(page))).toHaveCount(0); // a single page needs no page controls
  await page.keyboard.press('ArrowLeft');
  await expect(position(viewer(page))).toHaveText('1 / 4');
  // Editing continues on the same page.
  await page.keyboard.press('PageDown');
  await viewer(page).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(position(editor(page))).toHaveText('2 / 4');
  await expect.poll(() => pageInView(editor(page))).toBe(2);
});

test('AI describes all pages together and restores the page in view', async ({ page }) => {
  const requests = [];
  const image = (await (async () => { await page.goto('/'); return png(page, '#fff'); })()).toString('base64');
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const parts = body.generationConfig?.responseModalities ? [{ inlineData: { mimeType: 'image/png', data: image } }] : [{ text: JSON.stringify({ description: 'Anna Malá writes about the harvest.', location: 'Nowhere', people_count: 0 }) }];
    await route.fulfill({ json: { candidates: [{ content: { role: 'model', parts } }] } });
  });
  await seed(page, [{ id: 'letter', pages: 3, description: '', notes: 'from the war years', senders: [{ name: 'Anna Malá', personId: 'a' }] }]);
  await expect(page.locator('.doc-tile')).toContainText('Author: Anna Malá');
  await page.locator('.doc-tile').click();
  await editor(page).getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Grandma Anna writes about the harvest.');
  const parts = requests[0].contents[0].parts;
  expect(parts.filter(part => part.inlineData)).toHaveLength(3);
  const text = parts.find(part => part.text).text;
  expect(text).toContain('Grandma Anna'); expect(text).toContain('from the war years');
  expect((await stored(page, 'letter')).location).toBe(''); // only the description is written

  await page.keyboard.press('Escape');
  await page.locator('.doc-tile').click();
  await editor(page).getByRole('button', { name: 'Go to page 2', exact: true }).click();
  await editor(page).getByRole('button', { name: 'Restore page', exact: true }).click();
  await expect(editor(page).getByText('Restored by AI', { exact: true })).toBeVisible();
  const prompt = requests[1].contents[0].parts.find(part => part.text).text;
  expect(prompt).toContain('Preserve every letter'); expect(prompt).not.toContain('naturally colorize');
  await expect.poll(async () => (await stored(page, 'letter')).pages.map(item => Boolean(item.restoredUrl))).toEqual([false, true, false]);
  await editor(page).getByRole('button', { name: 'Switch between original and restored' }).click();
  await expect(editor(page).getByText('Original scan', { exact: true })).toBeVisible();
});

test('senders follow people renamed in or removed from the family tree', async ({ page }) => {
  await seed(page, [{ id: 'letter', pages: 1, senders: [{ name: 'Anna Malá', personId: 'a' }], recipients: [{ name: 'Ján Malý' }] }]);
  await expect(tile(page, 'letter')).toContainText('Anna Malá → Ján Malý');
  const result = await page.evaluate(async tree => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.loadDocuments();
    await storageService.saveFamilyTree({ ...tree, people: tree.people.map(person => ({ ...person, name: person.id === 'a' ? 'Anna Nová' : 'Janko Malý' })) });
    const renamed = (await storageService.loadDocuments())[0];
    await storageService.saveFamilyTree({ rootId: 'j', families: [], people: [{ id: 'j', name: 'Janko Malý' }] });
    return { renamed: [renamed.senders, renamed.recipients], removed: (await storageService.loadDocuments())[0].senders };
  }, TREE);
  expect(result.renamed).toEqual([[{ name: 'Anna Nová', personId: 'a' }], [{ name: 'Janko Malý', personId: 'j' }]]);
  expect(result.removed[0].name).toBe('Anna Nová');
});

test('a local folder keeps documents in their own file and never overwrites a damaged one', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    window.showDirectoryPicker = async () => root;
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    await storageService.connectFileSystem();
    const canvas = document.createElement('canvas'); canvas.width = 30; canvas.height = 40; canvas.getContext('2d').fillRect(0, 0, 30, 40);
    const pages = [await storageService.storeDocumentPage('x', canvas.toDataURL(), 'a.png'), await storageService.storeDocumentPage('x', canvas.toDataURL(), 'b.png')];
    await storageService.saveDocument({ id: 'x', pages, uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: 'one', notes: '' });
    const [loaded] = await storageService.loadDocuments();
    await storageService.saveDocument({ ...loaded, description: 'two', pages: [loaded.pages[1], loaded.pages[0]] });
    const read = async () => (await (await root.getFileHandle('ancestry_documents.json')).getFile()).text();
    const file = JSON.parse(await read());
    const shown = await (await fetch((await storageService.loadDocuments())[0].pages[0].originalUrl)).blob();
    const writer = await (await root.getFileHandle('ancestry_documents.json')).createWritable(); await writer.write('{broken'); await writer.close();
    const failed = await storageService.loadDocuments().then(() => false, () => true);
    const refused = await storageService.saveDocument({ ...loaded, description: 'three' }).then(() => false, () => true);
    return { file, type: shown.type, failed, refused, after: await read() };
  });
  expect(result.file).toHaveLength(1);
  expect(result.file[0]).toMatchObject({ description: 'two', pages: [{ fileName: 'b.png' }, { fileName: 'a.png' }] });
  expect(result.file[0].pages[0].originalUrl).toMatch(/^images\/document_x_.*_original_.*\.png$/);
  expect(result).toMatchObject({ type: 'image/png', failed: true, refused: true, after: '{broken' });
});

test('phones get a third tab and Slovak says Dokumenty', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await seed(page, [{ id: 'list', pages: 2 }], { language: 'sk' });
  await expect(page.getByRole('heading', { level: 1, name: 'Dokumenty', exact: true })).toBeVisible();
  await page.getByRole('switch', { name: 'Režim úprav' }).click();
  await page.locator('.doc-tile').click();
  const dialog = page.getByRole('dialog', { name: 'Prehliadač dokumentu' });
  await dialog.getByRole('button', { name: 'Nasledujúca strana' }).click();
  await expect.poll(() => pageInView(dialog)).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

/** The page under a point of the window, as a share of that page: it stays there while zooming around the point. */
const spotAt = (scope, x, y) => scope.locator('.doc-scroll').evaluate((element, [x, y]) => {
  for (const image of element.querySelectorAll('.doc-page img')) {
    const box = image.getBoundingClientRect();
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return { page: image.alt.split(':')[0], x: (x - box.left) / box.width, y: (y - box.top) / box.height };
  }
  return null;
}, [x, y]);
const expectSpot = (actual, expected) => {
  expect(actual?.page).toBe(expected.page);
  expect(Math.abs(actual.x - expected.x)).toBeLessThan(0.02); expect(Math.abs(actual.y - expected.y)).toBeLessThan(0.02);
};
const pageWidth = scope => scope.locator('.doc-page img').first().evaluate(image => image.getBoundingClientRect().width);

test('a page is zoomed by the wheel with Ctrl, a double click and the buttons, and dragged around', async ({ page }) => {
  await seed(page, [{ id: 'first', pages: 3 }, { id: 'second', pages: 1 }]);
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).click();
  await tile(page, 'first').click();
  const scope = viewer(page), pages = scope.locator('.doc-scroll');
  await expect(position(scope)).toHaveText('1 / 3');
  const whole = await pageWidth(scope), area = await pages.boundingBox();
  const at = { x: area.x + area.width / 2 + 60, y: area.y + area.height / 2 - 80 };
  const spot = await spotAt(scope, at.x, at.y);
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down('Control');
  for (let turn = 0; turn < 3; turn++) await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(() => pageWidth(scope)).toBeGreaterThan(whole * 3);
  expectSpot(await spotAt(scope, at.x, at.y), spot);
  expect(await page.evaluate(() => [devicePixelRatio, visualViewport.scale, document.documentElement.scrollWidth <= innerWidth])).toEqual([1, 1, true]); // only the page grew

  const before = await pages.evaluate(element => [element.scrollLeft, element.scrollTop]);
  await page.mouse.down(); await page.mouse.move(at.x - 50, at.y - 40, { steps: 5 }); await page.mouse.up();
  const after = await pages.evaluate(element => [element.scrollLeft, element.scrollTop]);
  expect(Math.round(after[0] - before[0])).toBe(50); expect(Math.round(after[1] - before[1])).toBe(40);

  // Turning the page keeps the zoom; the arrows read a zoomed page before going on.
  await page.keyboard.press('PageDown');
  await expect(position(scope)).toHaveText('2 / 3');
  await expect.poll(() => pageInView(scope)).toBe(2);
  await page.keyboard.press('ArrowDown');
  await expect(position(scope)).toHaveText('2 / 3');
  await scope.getByRole('button', { name: 'Show the whole page', exact: true }).click();
  await expect.poll(() => pageWidth(scope)).toBeCloseTo(whole, 0);
  await expect.poll(() => pageInView(scope)).toBe(2);

  await page.mouse.dblclick(at.x, at.y);
  await expect.poll(() => pageWidth(scope)).toBeCloseTo(whole * 2.5, 0);
  await page.mouse.dblclick(at.x, at.y);
  await expect.poll(() => pageWidth(scope)).toBeCloseTo(whole, 0);
  await expect(scope.getByRole('button', { name: 'Zoom out', exact: true })).toBeDisabled();
  await scope.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => pageWidth(scope)).toBeCloseTo(whole * 1.5, 0);

  // The next document starts whole; the reading size can be zoomed as well.
  await page.keyboard.press('ArrowRight');
  await expect(scope.getByRole('button', { name: 'Zoom out', exact: true })).toBeDisabled();
  await scope.getByRole('button', { name: 'Fit width, for reading', exact: true }).click();
  const wide = await pageWidth(scope);
  expect(wide).toBeGreaterThan(whole);
  await scope.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => pageWidth(scope)).toBeCloseTo(wide * 1.5, 0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('a swipe sideways changes the document, up and down the page, and the side arrows stay hidden', async ({ page }) => {
    await seed(page, [{ id: 'first', pages: 2, date: '1950' }, { id: 'second', pages: 1, date: '1960' }]);
    const client = await page.context().newCDPSession(page);
    const swipe = async (scope, x, y) => {
      const area = await scope.locator('.doc-scroll').boundingBox();
      const from = { x: area.x + area.width / 2 - x / 2, y: area.y + area.height / 2 - y / 2 };
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let step = 1; step <= 12; step++) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + x * step / 12, y: from.y + y * step / 12 }] });
        await page.waitForTimeout(16); // a frame, as a finger would take
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const at = page.getByLabel('Document position', { exact: true });
    for (const scope of [editor(page), viewer(page)]) {
      await tile(page, 'first').click();
      await expect(at).toHaveText('1 / 2');
      await expect(page.getByRole('button', { name: 'Next document', exact: true })).toHaveCSS('opacity', '0');
      await swipe(scope, 0, -0.6 * (await scope.locator('.doc-scroll').boundingBox()).height);
      await expect(position(scope)).toHaveText('2 / 2');
      await expect(at).toHaveText('1 / 2');
      await page.waitForTimeout(500);
      await swipe(scope, -200, 0);
      await expect(at).toHaveText('2 / 2');
      await swipe(scope, 200, 0);
      await expect(at).toHaveText('1 / 2');
      await page.keyboard.press('Escape');
      await page.getByRole('switch', { name: 'Edit mode', exact: true }).setChecked(false);
    }
  });

  test('two fingers zoom only the page, one finger moves it, and a swipe changes the document only at full size', async ({ page }) => {
    await seed(page, [{ id: 'first', pages: 2 }, { id: 'second', pages: 1 }]);
    const client = await page.context().newCDPSession(page);
    const touch = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
    const at = page.getByLabel('Document position', { exact: true });
    for (const scope of [editor(page), viewer(page)]) {
      await tile(page, 'first').click();
      const pages = scope.locator('.doc-scroll');
      await expect(at).toHaveText('1 / 2');
      const whole = await pageWidth(scope), area = await pages.boundingBox();
      const x = area.x + area.width / 2 + 20, y = area.y + area.height / 2 - 40;
      const spot = await spotAt(scope, x, y);
      const fingers = spread => [{ x: x - spread, y, id: 1 }, { x: x + spread, y, id: 2 }];
      await touch('touchStart', ...fingers(30));
      for (let step = 1; step <= 10; step++) { await touch('touchMove', ...fingers(30 + 6 * step)); await page.waitForTimeout(16); }
      await touch('touchEnd');
      await expect.poll(async () => await pageWidth(scope) / whole).toBeCloseTo(3, 1);
      expectSpot(await spotAt(scope, x, y), spot);
      expect(await page.evaluate(() => visualViewport.scale)).toBe(1);

      const left = await pages.evaluate(element => element.scrollLeft);
      await touch('touchStart', { x, y });
      for (let step = 1; step <= 12; step++) { await touch('touchMove', { x: x - 10 * step, y }); await page.waitForTimeout(16); }
      await page.waitForTimeout(120); // rests, so that the page does not run on
      await touch('touchEnd');
      expect(await pages.evaluate(element => element.scrollLeft)).toBeGreaterThan(left + 60);
      await expect(at).toHaveText('1 / 2');

      const controls = await scope.getByRole('group', { name: 'Page controls' }).boundingBox();
      expect(controls.x).toBeGreaterThanOrEqual(0); expect(controls.x + controls.width).toBeLessThanOrEqual(390);
      await scope.getByRole('button', { name: 'Show the whole page', exact: true }).click();
      await expect.poll(() => pageWidth(scope)).toBeCloseTo(whole, 0);
      await page.touchscreen.tap(x, y); await page.touchscreen.tap(x, y);
      await expect.poll(async () => await pageWidth(scope) / whole).toBeCloseTo(2.5, 1);
      await page.keyboard.press('Escape');
      await page.getByRole('switch', { name: 'Edit mode', exact: true }).setChecked(false);
    }
  });
});
