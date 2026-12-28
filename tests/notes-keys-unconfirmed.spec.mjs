import { test, expect } from '@playwright/test';

const TREE = {
  rootId: 'young',
  people: [
    { id: 'old', name: 'Jozef Hyža', birthDate: '1890', deathDate: '1962', descriptionName: 'Grandpa Jozef' },
    { id: 'young', name: 'Jozef Hyža', birthDate: '1960' }, { id: 'anna', name: 'Anna' },
  ],
  families: [{ id: 'f', parentIds: ['young', 'anna'], childIds: [] }, { id: 'g', parentIds: ['old'], childIds: ['young'] }],
};
const seed = async (page, photos) => {
  await page.goto('/');
  await page.evaluate(async ({ photos, tree }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 300;
    canvas.getContext('2d').fillRect(0, 0, 400, 300);
    for (const photo of photos) await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1,
      description: photo.id, dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, ...photo });
    await storageService.saveFamilyTree(tree);
  }, { photos, tree: TREE });
  await page.reload();
};
const stored = (page, id = 'one') => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos()).find(photo => photo.id === id);
}, id);
const open = async (page, name = 'one') => {
  await page.getByRole('img', { name, exact: true }).click();
  return page.getByRole('dialog', { name: 'Photo Details', exact: true });
};
const FULL = { id: 'one', dateOfPhoto: '1961', location: 'Senica', people: ['Jozef Hyža', 'Anna'], personIds: ['old', 'young'], faceTags: [{ id: 't', name: 'Jozef Hyža', personId: 'old', x: 30, y: 30 }] };

test('date, place and people can be marked as unconfirmed, and the marks show wherever they are shown', async ({ page }) => {
  await seed(page, [FULL]);
  const editor = await open(page);
  await editor.getByRole('checkbox', { name: 'Unconfirmed: Date Taken', exact: true }).check();
  await editor.getByRole('checkbox', { name: 'Unconfirmed: Location', exact: true }).check();
  const person = editor.getByRole('button', { name: 'Unconfirmed: Jozef Hyža (1890 - 1962)', exact: true });
  await person.click();
  await expect(person).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.getByRole('button', { name: 'Unconfirmed: Jozef Hyža (1960 - ?)', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await stored(page)).unconfirmed).toEqual({ date: true, location: true, people: [{ name: 'Jozef Hyža', personId: 'old' }] });

  await editor.getByRole('button', { name: 'View mode', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Photo viewer', exact: true }).getByRole('note', { name: 'Unconfirmed' })).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(page.locator('main')).toContainText('1961 (?)'); // the gallery caption
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  const show = page.getByRole('dialog', { name: 'Slideshow', exact: true });
  await expect(show).toContainText('Senica (?)');
  await expect(show).toContainText('1961 (?)');
  await show.getByRole('button', { name: 'Show people', exact: true }).click();
  await expect(show).toContainText('Jozef Hyža (1890 - 1962) (?)');
  await expect(show).not.toContainText('Jozef Hyža (1960 - ?) (?)');
  await page.keyboard.press('Escape');

  await page.goto('/');
  const again = await open(page);
  await expect(again.getByRole('checkbox', { name: 'Unconfirmed: Date Taken', exact: true })).toBeChecked();
  await again.getByRole('checkbox', { name: 'Unconfirmed: Date Taken', exact: true }).uncheck();
  await again.getByRole('button', { name: 'Unconfirmed: Jozef Hyža (1890 - 1962)', exact: true }).click();
  await expect.poll(async () => (await stored(page)).unconfirmed).toEqual({ date: false, location: true, people: [] });
});

test('a mark goes away with the value it belongs to', async ({ page }) => {
  await seed(page, [{ ...FULL, unconfirmed: { date: true, location: true, people: [{ name: 'Anna', personId: 'anna' }] } }]);
  const editor = await open(page);
  await editor.getByRole('textbox', { name: 'Location', exact: true }).or(editor.getByRole('combobox', { name: 'Location', exact: true })).fill('');
  await editor.getByRole('combobox', { name: 'Date Taken precision', exact: true }).selectOption('none');
  await editor.getByRole('button', { name: 'Remove person: Anna (? - ?)', exact: true }).click();
  await expect(editor.getByRole('checkbox', { name: /^Unconfirmed/ })).toHaveCount(0);
  await expect.poll(async () => (await stored(page)).unconfirmed).toEqual({ date: false, location: false, people: [] });
});

test('a mark follows a person who is renamed, and an unconfirmed face names nobody else', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ people, photo }) => {
    const { relinker } = await import('/utils/personDirectory.ts');
    const { buildFaceReferences } = await import('/utils/faceMatching.ts');
    const renamed = relinker(people, people.map(person => person.id === 'old' ? { ...person, name: 'Juraj Hyža' } : person))(photo);
    const joined = relinker([{ id: 'x', name: 'Eva' }], [{ id: 'x', name: 'Eva Nová' }])({ id: 'p', people: ['Eva'], faceTags: [], unconfirmed: { date: true, people: [{ name: 'Eva' }] } });
    const embedding = Array.from({ length: 128 }, (_, index) => index ? 0 : 1);
    const scanned = { ...photo, faceRecognition: { modelId: 'm', faces: [{ id: 'f', x: 20, y: 20, width: 20, height: 20, confidence: 1, embedding }] } };
    return { renamed: renamed.unconfirmed, joined: joined.unconfirmed, unsure: buildFaceReferences([scanned], people, 'm').length, sure: buildFaceReferences([{ ...scanned, unconfirmed: {} }], people, 'm').length };
  }, { people: TREE.people, photo: { ...FULL, unconfirmed: { people: [{ name: 'Jozef Hyža', personId: 'old' }] } } });
  expect(result).toEqual({ renamed: { people: [{ name: 'Juraj Hyža', personId: 'old' }] }, joined: { date: true, people: [{ name: 'Eva Nová', personId: 'x' }] }, unsure: 0, sure: 1 });
});

test('internal notes are saved and searchable but not shown in the viewer or slideshow', async ({ page }) => {
  await seed(page, [FULL, { id: 'two' }]);
  const editor = await open(page);
  await editor.getByRole('textbox', { name: 'Internal notes', exact: true }).fill('Žatva u starých rodičov, album 3'); await editor.getByRole('textbox', { name: 'Internal notes', exact: true }).blur();
  await expect.poll(async () => (await stored(page)).notes).toBe('Žatva u starých rodičov, album 3');
  await editor.getByRole('button', { name: 'View mode', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Photo viewer', exact: true })).toContainText('Senica');
  await expect(page.getByRole('dialog', { name: 'Photo viewer', exact: true })).not.toContainText('album 3');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Slideshow', exact: true })).toContainText('Senica');
  await expect(page.getByRole('dialog', { name: 'Slideshow', exact: true })).not.toContainText('album 3');
  await page.keyboard.press('Escape');
  await page.getByPlaceholder('Search memories').fill('zatva rodicov');
  await expect.poll(() => page.locator('main img').evaluateAll(images => images.map(image => image.alt))).toEqual(['one']);
});

test('the AI gets the notes and the marks as background', async ({ page }) => {
  let request = '';
  await page.route('https://generativelanguage.googleapis.com/**', route => {
    request = route.request().postData();
    return route.fulfill({ json: { candidates: [{ content: { parts: [{ text: JSON.stringify({ description: 'Harvest near Senica.', location: 'Senica', people_count: 2 }) }] } }] } });
  });
  await page.addInitScript(() => localStorage.setItem('ancestry-lens-gemini-key', 'test-key'));
  await seed(page, [{ ...FULL, notes: 'Harvest at the grandparents', unconfirmed: { date: true, people: [{ name: 'Jozef Hyža', personId: 'old' }] } }]);
  const editor = await open(page);
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Harvest near Senica.');
  const text = JSON.parse(request).contents.flatMap(content => content.parts || content).map(part => part.text || '').join('');
  expect(JSON.parse(text.slice(text.indexOf('{')))).toMatchObject({ notes: 'Harvest at the grandparents', unconfirmed: ['date', 'person: Grandpa Jozef'] });
  expect((await stored(page)).notes).toBe('Harvest at the grandparents');
});

// The dialog against a stand-in for the cloud archive's settings record.
const openSettings = async (page, shared) => {
  await page.evaluate(async shared => {
    const { setSharedAiSettings } = await import('/services/aiKeys.ts');
    const { storageService } = await import('/services/storageService.ts');
    if (shared) setSharedAiSettings(shared, () => true);
    window.sharedSaves = [];
    storageService.saveSharedAiSettings = async value => {
      if (window.failSharedSave) throw new Error('offline');
      window.sharedSaves.push(value); setSharedAiSettings(value, () => true);
    };
  }, shared);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  return page.getByRole('dialog', { name: 'Configuration', exact: true });
};
const keys = page => page.evaluate(async () => {
  const { aiKeySource, getAiKey } = await import('/services/aiKeys.ts');
  return { source: aiKeySource('gemini'), key: getAiKey('gemini'), browser: localStorage.getItem('ancestry-lens-gemini-key'), saves: window.sharedSaves };
});

test('a key known only to this browser can be shared with all devices of the cloud archive', async ({ page }) => {
  await seed(page, [FULL]);
  await page.evaluate(() => { localStorage.setItem('ancestry-lens-gemini-key', 'browser-key'); localStorage.setItem('ancestry-lens-caption-provider', 'claude'); });
  const dialog = await openSettings(page, { keys: {} });
  await expect(dialog).toContainText('This key works only on this device.');
  await page.evaluate(() => { window.failSharedSave = true; });
  await dialog.getByRole('button', { name: 'Share with all devices', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('could not be saved');
  expect(await keys(page)).toMatchObject({ source: 'browser', browser: 'browser-key' });
  await page.evaluate(() => { window.failSharedSave = false; });
  await dialog.getByRole('button', { name: 'Share with all devices', exact: true }).click();
  await expect(dialog).toContainText('Shared with all devices signed in to this archive.');
  expect(await keys(page)).toEqual({ source: 'shared', key: 'browser-key', browser: null, saves: [{ keys: { gemini: 'browser-key' }, captionProvider: 'claude', restorationProvider: 'gemini' }] });
});

test('in the cloud archive a new key and the choice of provider are saved for all devices', async ({ page }) => {
  await seed(page, [FULL]);
  const dialog = await openSettings(page, { keys: { claude: 'c' } });
  await dialog.getByLabel('Gemini API key', { exact: true }).fill(' new-key ');
  await dialog.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(dialog).toContainText('Shared with all devices signed in to this archive.');
  expect(await keys(page)).toMatchObject({ source: 'shared', key: 'new-key', browser: null });
  await dialog.getByRole('radio', { name: 'FLUX Kontext', exact: true }).click();
  await expect(dialog.getByRole('radio', { name: 'FLUX Kontext', exact: true })).toHaveAttribute('aria-checked', 'true');
  expect((await keys(page)).saves.at(-1)).toMatchObject({ keys: { claude: 'c' }, restorationProvider: 'flux' });
});

test('without a cloud archive a key stays in this browser', async ({ page }) => {
  await seed(page, [FULL]);
  const dialog = await openSettings(page, null);
  await dialog.getByLabel('Gemini API key', { exact: true }).fill('mine');
  await dialog.getByRole('button', { name: 'Save', exact: true }).first().click();
  expect(await keys(page)).toEqual({ source: 'browser', key: 'mine', browser: 'mine', saves: [] });
  await expect(dialog.getByRole('button', { name: 'Share with all devices' })).toHaveCount(0);
});

test('a stored settings record is read defensively', async ({ page }) => {
  await page.goto('/');
  const parsed = await page.evaluate(async () => {
    const { parseSharedAiSettings } = await import('/services/aiKeys.ts');
    return [undefined, 'x', { keys: { gemini: ' a ', fal: 3, other: 'z', claude: '' }, captionProvider: 'gpt', restorationProvider: 'flux' }].map(parseSharedAiSettings);
  });
  expect(parsed).toEqual([{ keys: {} }, { keys: {} }, { keys: { gemini: 'a' }, restorationProvider: 'flux' }]);
});
