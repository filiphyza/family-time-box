import { test, expect } from '@playwright/test';

// Two people called Jozef Hyža (grandfather and grandson) and a few others.
const TREE = {
  rootId: 'young',
  people: [
    { id: 'old', name: 'Jozef Hyža', birthDate: '1890', deathDate: '1962', relationshipGender: 'male', descriptionName: 'Grandpa Jozef' },
    { id: 'father', name: 'Ján Hyža (1930)', birthDate: '1930', relationshipGender: 'male' },
    { id: 'young', name: 'Jozef Hyža', birthDate: '1960-04-02', relationshipGender: 'male' },
    { id: 'anna', name: 'Anna Nová' },
  ],
  families: [
    { id: 'f1', parentIds: ['old'], childIds: ['father'] },
    { id: 'f2', parentIds: ['father'], childIds: ['young'] },
    { id: 'f3', parentIds: ['young', 'anna'], childIds: [] },
  ],
};
const PHOTOS = [
  { id: 'old-photo', people: ['Jozef Hyža'], personIds: ['old'] },
  { id: 'young-photo', people: ['Jozef Hyža'], personIds: ['young'], faceTags: [{ id: 'tag-young', name: 'Jozef Hyža', personId: 'young', x: 30, y: 30 }] },
  { id: 'both-photo', people: ['Jozef Hyža', 'Anna Nová'], personIds: ['old', 'young'],
    faceTags: [{ id: 'tag-old', name: 'Jozef Hyža', personId: 'old', x: 25, y: 40 }, { id: 'tag-both-young', name: 'Jozef Hyža', personId: 'young', x: 75, y: 40 }] },
  { id: 'empty-photo', people: [] },
];

const seed = async (page, { tree = TREE, photos = PHOTOS } = {}) => {
  await page.goto('/');
  await page.evaluate(async ({ tree, photos }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 300;
    canvas.getContext('2d').fillRect(0, 0, 400, 300);
    for (const photo of photos) await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1,
      description: photo.id, dateOfPhoto: '', tags: [], faceTags: [], isRestoring: false, ...photo });
    await storageService.saveFamilyTree(tree);
  }, { tree, photos });
  await page.reload();
};
const stored = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  return { tree: await storageService.loadFamilyTree(), photos: Object.fromEntries((await storageService.loadPhotos()).map(photo => [photo.id, photo])) };
});
const shown = page => page.locator('main img').evaluateAll(images => images.map(image => image.alt).sort());
const openPhoto = async (page, id) => {
  await page.getByRole('img', { name: id, exact: true }).click();
  return page.getByRole('dialog', { name: 'Photo Details' });
};
const openPerson = async (page, id) => {
  await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
  await page.getByRole('button', { name: 'Fit tree', exact: true }).click();
  await page.locator(`.ft-node[data-person-id="${id}"]`).click();
  return page.locator('#family-tree-details');
};

test('labels carry the years of birth and death', async ({ page }) => {
  await page.goto('/');
  const labels = await page.evaluate(async () => {
    const { personLabel } = await import('/utils/people.ts');
    return [
      { name: 'Ján Hyža', birthDate: '1890-03-02', deathDate: '1962' }, { name: 'Ján Hyža', birthDate: '1989' }, { name: 'Ján Hyža', deathDate: '1944-02' },
      { name: 'Ján Hyža', birthDate: '--05' }, { name: 'Ján Hyža (1843)', birthDate: '1843' }, { name: 'Ján Hyža (1843)' }, { name: 'Ján Hyža (1843)', birthDate: '1845' },
      { name: 'Ján Hyža (starší)', birthDate: '1843' }, { name: 'Ján Hyža' }, { name: 'Ján Hyža', birthDate: '1960-05', living: true }, { name: 'Ján Hyža', living: true },
      { name: 'Ján Hyža (1960)', birthDate: '1960', living: true }, { name: 'Ján Hyža', birthDate: '1960', deathDate: '--05', living: true },
    ].map(personLabel);
  });
  expect(labels).toEqual(['Ján Hyža (1890 - 1962)', 'Ján Hyža (1989 - ?)', 'Ján Hyža (? - 1944)', 'Ján Hyža (? - ?)', 'Ján Hyža (1843 - ?)', 'Ján Hyža (1843) (? - ?)', 'Ján Hyža (1843) (1845 - ?)', 'Ján Hyža (starší) (1843 - ?)',
    'Ján Hyža (? - ?)', 'Ján Hyža (1960)', 'Ján Hyža (?)', 'Ján Hyža (1960)', 'Ján Hyža (1960 - ?)']);
});

test('someone confirmed to be living is shown with the birth year only', async ({ page }) => {
  await seed(page);
  const details = await openPerson(page, 'young');
  const heading = details.getByRole('heading', { level: 2 });
  await expect(heading).toHaveText('Jozef Hyža (1960 - ?)');
  await details.getByRole('button', { name: 'Edit details', exact: true }).click();
  const living = details.getByRole('checkbox', { name: 'Still living', exact: true });
  const death = details.getByRole('group', { name: /^Date of death/ });
  await expect(living).not.toBeChecked();
  await expect(death).toBeVisible();
  await living.check();
  await expect(death).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('living.png') });
  await details.getByRole('button', { name: 'Save person', exact: true }).click();
  await expect(heading).toHaveText('Jozef Hyža (1960)');
  await expect(details.getByText('Still living', { exact: true })).toBeVisible();
  const young = async () => (await stored(page)).tree.people.find(person => person.id === 'young');
  expect(await young()).toMatchObject({ birthDate: '1960-04-02', living: true });

  await page.goto('/');
  const editor = await openPhoto(page, 'young-photo');
  await expect(editor.getByRole('button', { name: 'Remove face tag: Jozef Hyža (1960)', exact: true })).toHaveCount(1);
  await page.keyboard.press('Escape');

  // Unticking brings the date of death back, and entering one ends the mark.
  await openPerson(page, 'young');
  await details.getByRole('button', { name: 'Edit details', exact: true }).click();
  await expect(living).toBeChecked();
  await living.uncheck();
  await details.getByRole('combobox', { name: 'Date of death precision', exact: true }).selectOption('year');
  await details.getByRole('spinbutton', { name: 'Date of death year', exact: true }).fill('2020');
  await details.getByRole('button', { name: 'Save person', exact: true }).click();
  await expect(heading).toHaveText('Jozef Hyža (1960 - 2020)');
  expect(await young()).not.toHaveProperty('living');
});

test('years typed into a name are not taken for a family name', async ({ page }) => {
  await page.goto('/');
  const maiden = await page.evaluate(async tree => {
    const { getFamilyMaidenNames, getPersonNameParts } = await import('/utils/people.ts');
    return { parts: getPersonNameParts({ name: 'Ján Hyža (1930)' }), names: Object.fromEntries([...getFamilyMaidenNames(tree)].map(([id, info]) => [id, [info.value, info.display]])) };
  }, TREE);
  expect(maiden.parts).toEqual({ firstName: 'Ján', lastName: 'Hyža (1930)' });
  expect(maiden.names).toMatchObject({ young: ['Hyža', ''], father: ['Hyža', ''] });
});

test('the filter keeps two people with the same name apart', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'All people', exact: true }).click();
  const people = page.getByRole('group', { name: 'All people', exact: true });
  await people.getByRole('checkbox', { name: 'Jozef Hyža (1890 - 1962)', exact: true }).check();
  await expect.poll(() => shown(page)).toEqual(['both-photo', 'old-photo']);
  await people.getByRole('checkbox', { name: 'Jozef Hyža (1890 - 1962)', exact: true }).uncheck();
  await people.getByRole('checkbox', { name: 'Jozef Hyža (1960 - ?)', exact: true }).check();
  await expect.poll(() => shown(page)).toEqual(['both-photo', 'young-photo']);
});

test('the photo picker offers both, stores the chosen one, and removes only that one', async ({ page }) => {
  await seed(page);
  const editor = await openPhoto(page, 'empty-photo');
  const picker = editor.getByRole('combobox', { name: 'Person name', exact: true });
  await picker.fill('jozef hyza');
  const people = editor.getByRole('listbox').getByRole('option');
  await expect(people).toHaveText([/^Jozef Hyža \(1/, /^Jozef Hyža \(1/, 'Create person: jozef hyza']);
  await editor.getByRole('option', { name: 'Jozef Hyža (1890 - 1962)', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Remove person: Jozef Hyža (1890 - 1962)', exact: true })).toBeVisible();
  await expect.poll(async () => (await stored(page)).photos['empty-photo'].personIds).toEqual(['old']);
  await picker.fill('Jozef');
  await editor.getByRole('option', { name: 'Jozef Hyža (1960 - ?)', exact: true }).click();
  await expect.poll(async () => (await stored(page)).photos['empty-photo'].personIds).toEqual(['old', 'young']);
  await editor.getByRole('button', { name: 'Remove person: Jozef Hyža (1890 - 1962)', exact: true }).click();
  await expect.poll(async () => (await stored(page)).photos['empty-photo']).toMatchObject({ people: ['Jozef Hyža'], personIds: ['young'] });
  await editor.getByRole('button', { name: 'Remove person: Jozef Hyža (1960 - ?)', exact: true }).click();
  await expect.poll(async () => (await stored(page)).photos['empty-photo']).toMatchObject({ people: [], personIds: [] });
});

test('name tags on faces and in the people list carry the years', async ({ page }) => {
  await seed(page);
  const editor = await openPhoto(page, 'both-photo');
  for (const label of ['Jozef Hyža (1890 - 1962)', 'Jozef Hyža (1960 - ?)']) {
    const tag = editor.getByRole('button', { name: `Remove face tag: ${label}`, exact: true });
    await expect(tag).toHaveCount(1);
    await expect(tag.locator('..')).toContainText(label);
    await expect(editor.getByRole('button', { name: `Remove person: ${label}`, exact: true })).toBeVisible();
  }
});

test('typing a shared name and pressing Add does not guess', async ({ page }) => {
  await seed(page);
  const editor = await openPhoto(page, 'empty-photo');
  await editor.getByRole('combobox', { name: 'Person name', exact: true }).fill('Jozef Hyža');
  await editor.getByRole('button', { name: 'Add person', exact: true }).click();
  await expect(editor.getByRole('listbox').getByRole('option')).toHaveCount(2);
  expect((await stored(page)).photos['empty-photo'].people).toEqual([]);
});

test('removing one of two namesakes from a photo keeps the other and their face tag', async ({ page }) => {
  await seed(page);
  const editor = await openPhoto(page, 'both-photo');
  await editor.getByRole('button', { name: 'Remove person: Jozef Hyža (1890 - 1962)', exact: true }).click();
  await expect.poll(async () => (await stored(page)).photos['both-photo'].personIds).toEqual(['young']);
  const photo = (await stored(page)).photos['both-photo'];
  expect(photo.people).toEqual(['Jozef Hyža', 'Anna Nová']);
  expect(photo.faceTags.map(tag => tag.id)).toEqual(['tag-both-young']);
});

test('the viewer and the slideshow show years with names', async ({ page }) => {
  await seed(page);
  const editor = await openPhoto(page, 'both-photo');
  await editor.getByRole('button', { name: 'View mode', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: 'Photo viewer' });
  await expect(viewer).toContainText('Jozef Hyža (1890 - 1962)');
  await expect(viewer).toContainText('Jozef Hyža (1960 - ?)');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  const show = page.getByRole('dialog', { name: 'Slideshow', exact: true });
  await show.getByRole('button', { name: 'Show people', exact: true }).click();
  for (let turn = 0; turn < 4 && await show.locator('img').getAttribute('alt') !== 'both-photo'; turn++) await page.keyboard.press('ArrowRight');
  await expect(show).toContainText('Jozef Hyža (1890 - 1962)');
  await expect(show).toContainText('Anna Nová');
});

test('renaming one namesake touches only their photos', async ({ page }) => {
  await seed(page);
  const details = await openPerson(page, 'old');
  await expect(details.getByRole('heading', { level: 2 })).toHaveText('Jozef Hyža (1890 - 1962)');
  await expect(details).toContainText('2 tagged photos');
  await details.getByRole('button', { name: 'Edit details', exact: true }).click();
  await details.getByRole('textbox', { name: 'First name', exact: true }).fill('Juraj');
  await details.getByRole('button', { name: 'Save person', exact: true }).click();
  await expect(details.getByRole('heading', { level: 2 })).toHaveText('Juraj Hyža (1890 - 1962)');
  const { photos } = await stored(page);
  expect(photos['old-photo'].people).toEqual(['Juraj Hyža']);
  expect(photos['young-photo'].people).toEqual(['Jozef Hyža']);
  expect(photos['both-photo'].people).toEqual(['Juraj Hyža', 'Jozef Hyža', 'Anna Nová']);
  expect(photos['both-photo'].faceTags.map(tag => tag.name)).toEqual(['Juraj Hyža', 'Jozef Hyža']);
});

test('a new relative may share a name: their photos stay with the first one', async ({ page }) => {
  await seed(page, { tree: { rootId: 'me', people: [{ id: 'me', name: 'Eva' }, { id: 'jozef', name: 'Jozef' }], families: [{ id: 'f', parentIds: ['me', 'jozef'], childIds: [] }] },
    photos: [{ id: 'legacy', people: ['Jozef'], faceTags: [{ id: 'tag', name: 'Jozef', x: 50, y: 50 }] }] });
  const details = await openPerson(page, 'jozef');
  await details.getByRole('button', { name: 'Add parent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add parent', exact: true });
  await dialog.getByRole('combobox').fill('Jozef');
  await dialog.getByRole('option', { name: 'New person with the same name: Jozef', exact: true }).click();
  // Nothing tells them apart yet, so the year of birth is asked for.
  await expect(dialog.getByRole('status')).toContainText('already in the tree');
  await dialog.getByRole('textbox', { name: 'Year of birth', exact: true }).fill('19');
  await dialog.getByRole('button', { name: 'Add person', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('valid date');
  await dialog.getByRole('textbox', { name: 'Year of birth', exact: true }).fill('1901');
  await dialog.getByRole('button', { name: 'Add person', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(details.getByRole('heading', { level: 2 })).toHaveText('Jozef (1901 - ?)');
  await expect(details).toContainText('0 tagged photos');
  const { tree, photos } = await stored(page);
  expect(tree.people.filter(person => person.name === 'Jozef')).toHaveLength(2);
  expect(photos.legacy).toMatchObject({ people: ['Jozef'], personIds: ['jozef'], faceTags: [{ id: 'tag', name: 'Jozef', personId: 'jozef' }] });
  await page.reload();
  expect((await stored(page)).tree.people).toHaveLength(3);
});

test('name, maiden name and date of birth together have to be unique', async ({ page }) => {
  await page.goto('/');
  const codes = await page.evaluate(async () => {
    const { addFamilyMember, updateFamilyMember, validateFamilyTree } = await import('/utils/familyTree.ts');
    const tree = validateFamilyTree({ rootId: 'a', people: [{ id: 'a', name: 'Anna Nová', maidenName: 'Malá', birthDate: '1950' }, { id: 'b', name: 'Eva' }], families: [] });
    const attempt = change => { try { change(); return 'ok'; } catch (error) { return error.code; } };
    const rename = details => attempt(() => updateFamilyMember(tree, 'b', { firstName: 'Anna', lastName: 'Nová', ...details }));
    return {
      same: rename({ maidenName: 'malá', birthDate: '1950' }), otherBirth: rename({ maidenName: 'Malá', birthDate: '1951' }), otherMaiden: rename({ maidenName: 'Veľká', birthDate: '1950' }),
      nameOnly: rename({}), addSame: attempt(() => addFamilyMember({ ...tree, people: [...tree.people, { id: 'c', name: 'Eva', birthDate: '1900' }] }, 'Eva', { type: 'child', personId: 'a' })),
      savedDuplicate: attempt(() => validateFamilyTree({ rootId: null, people: [{ id: 'x', name: 'Eva' }, { id: 'y', name: 'Eva' }], families: [] })),
    };
  });
  expect(codes).toEqual({ same: 'duplicateName', otherBirth: 'ok', otherMaiden: 'ok', nameOnly: 'ok', addSame: 'ambiguousName', savedDuplicate: 'ok' });
});

test('photos of a deleted namesake do not pass to the other one', async ({ page }) => {
  const tree = { rootId: 'young', people: TREE.people.filter(person => person.id !== 'father'), families: [{ id: 'f3', parentIds: ['young', 'anna'], childIds: [] }] };
  await seed(page, { tree });
  const details = await openPerson(page, 'old');
  await details.getByRole('button', { name: 'Delete person', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete person' }).getByRole('button', { name: 'Delete person', exact: true }).click();
  await expect.poll(async () => (await stored(page)).tree.people.length).toBe(2);
  const { photos } = await stored(page);
  expect(photos['old-photo'].people).toEqual(['Jozef Hyža (1890 - 1962)']);
  expect(photos['both-photo'].people).toEqual(['Jozef Hyža (1890 - 1962)', 'Jozef Hyža', 'Anna Nová']);
  await page.getByRole('link', { name: 'Photos', exact: true }).first().click();
  await page.getByRole('button', { name: 'All people', exact: true }).click();
  await page.getByRole('group', { name: 'All people', exact: true }).getByRole('checkbox', { name: 'Jozef Hyža (1960 - ?)', exact: true }).check();
  await expect.poll(() => shown(page)).toEqual(['both-photo', 'young-photo']);
});

test('recently tagged people come first, then the most frequent, then by name', async ({ page }) => {
  const photos = [['p1', ['Cyril', 'Beáta']], ['p2', ['Cyril', 'Beáta']], ['p3', ['Cyril', 'Dana']], ['p4', []]].map(([id, people]) => ({ id, people }));
  await seed(page, { tree: { rootId: 'a', people: [{ id: 'a', name: 'Adam' }], families: [] }, photos });
  const filterOrder = async () => {
    await page.getByRole('button', { name: 'All people', exact: true }).click();
    const names = await page.getByRole('group', { name: 'All people', exact: true }).locator('label').allInnerTexts();
    await page.keyboard.press('Escape');
    return names.filter(name => !name.includes('family'));
  };
  expect(await filterOrder()).toEqual(['Cyril', 'Beáta', 'Dana', 'Adam (? - ?)']);
  const editor = await openPhoto(page, 'p4');
  const picker = editor.getByRole('combobox', { name: 'Person name', exact: true });
  await picker.click();
  await expect(editor.getByRole('listbox').getByRole('option')).toHaveText(['Cyril', 'Beáta', 'Dana', 'Adam (? - ?)']);
  await editor.getByRole('option', { name: 'Dana', exact: true }).click();
  await expect.poll(async () => (await stored(page)).photos.p4.people).toEqual(['Dana']);
  await picker.press('Escape');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  expect(await filterOrder()).toEqual(['Dana', 'Cyril', 'Beáta', 'Adam (? - ?)']);
  await page.reload(); // remembered with the archive
  await expect.poll(() => shown(page)).toHaveLength(4);
  expect(await filterOrder()).toEqual(['Dana', 'Cyril', 'Beáta', 'Adam (? - ?)']);
});

test('captions use each namesake\'s own wording, without years', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ people, photo }) => {
    const { captionContext, indexPeople } = await import('/utils/personDirectory.ts');
    const { buildCaptionRequest } = await import('/services/captionPrompt.ts');
    const { faceTags, people: described } = captionContext(photo, indexPeople(people));
    return buildCaptionRequest(faceTags, '', '', 'en', described).userText;
  }, { people: TREE.people, photo: PHOTOS[2] });
  expect(JSON.parse(result.slice(result.indexOf('{')))).toMatchObject({
    namedPeople: [{ name: 'Grandpa Jozef', xPercent: 25 }, { name: 'Jozef Hyža', xPercent: 75 }],
    taggedPeople: [{ name: 'Anna Nová' }, { name: 'Grandpa Jozef' }, { name: 'Jozef Hyža' }],
  });
});

test('removing a face tag takes the person off the photo, unless something else still names them', async ({ page }) => {
  const anna = (id, more = {}) => ({ id, name: 'Anna Nová', personId: 'anna', x: 30, y: 30, ...more });
  await seed(page, { photos: [
    { id: 'tagged', people: ['Anna Nová', 'Eva'], personIds: ['anna'], taggedAt: { 'id:anna': 5, 'name:eva': 6 }, unconfirmed: { people: [{ name: 'Anna Nová', personId: 'anna' }] }, faceTags: [anna('one')] },
    { id: 'twice', people: ['Anna Nová'], personIds: ['anna'], faceTags: [anna('one'), anna('two', { x: 70 })] },
    // The family named Anna; the app only suggested where her face is.
    { id: 'listed', people: ['Anna Nová'], personIds: ['anna'], faceTags: [anna('one', { aiSuggested: true })] },
    PHOTOS[2],
  ] });
  const remove = async (id, label) => {
    const editor = await openPhoto(page, id);
    await editor.getByRole('button', { name: `Show name: ${label}`, exact: true }).first().click();
    await editor.getByRole('button', { name: `Remove face tag: ${label}`, exact: true }).first().click();
    await expect.poll(async () => (await stored(page)).photos[id].faceTags.length).toBe(id === 'both-photo' || id === 'twice' ? 1 : 0);
    const photo = (await stored(page)).photos[id];
    const removable = await editor.getByRole('button', { name: /^Remove person: / }).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label').replace('Remove person: ', '')));
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    return { photo, removable };
  };

  const tagged = await remove('tagged', 'Anna Nová (? - ?)');
  expect(tagged.removable).toEqual(['Eva']);
  expect(tagged.photo).toMatchObject({ people: ['Eva'], personIds: [], taggedAt: { 'name:eva': 6 }, unconfirmed: { people: [] } });
  expect(tagged.photo.taggedAt).not.toHaveProperty('id:anna');

  const twice = await remove('twice', 'Anna Nová (? - ?)');
  expect(twice.photo).toMatchObject({ people: ['Anna Nová'], personIds: ['anna'] });
  const listed = await remove('listed', 'Anna Nová (? - ?)');
  expect(listed.photo).toMatchObject({ people: ['Anna Nová'], personIds: ['anna'] });

  // Two people share the name: only the one whose tag was removed goes.
  const both = await remove('both-photo', 'Jozef Hyža (1890 - 1962)');
  expect(both.photo).toMatchObject({ people: ['Jozef Hyža', 'Anna Nová'], personIds: ['young'], faceTags: [{ id: 'tag-both-young' }] });
  expect(both.removable).toEqual(['Jozef Hyža (1960 - ?)', 'Anna Nová (? - ?)']);
});
