import { test, expect } from '@playwright/test';

// The suggestions about series in Review. The rules themselves are in series-suggestions.spec.mjs.
const TRIP = { series: { id: 'trip', name: 'Trip' } };
/** `look`: the first numbers of the fingerprint; how similar two photos are is the angle between these. */
const JOIN = [
  { id: 't1', look: [1, 0.6], ...TRIP, dateOfPhoto: '1981' }, { id: 't2', look: [1, 0.1], ...TRIP }, { id: 't3', look: [1, 0.3], ...TRIP }, { id: 't4', look: [1, 1], ...TRIP },
  { id: 'like', look: [1] }, { id: 'other', look: [0, 0, 0, 1] },
];
const VALUE = [
  { id: 'a', ...TRIP, location: 'Senica', dateOfPhoto: '1989-03-11' }, { id: 'b', ...TRIP, location: 'Senica', dateOfPhoto: '1989-03-11' },
  { id: 'c', ...TRIP, location: 'Senica', dateOfPhoto: '1989', unconfirmed: { date: true } }, { id: 'd', ...TRIP, dateOfPhoto: '1989-03-11' }, { id: 'e', ...TRIP, dateOfPhoto: '1989-03-11' },
];
/** Like `JOIN`, but the photo has something else to review, so the review can come back to it. */
const JOIN_PLACED = JOIN.map(photo => photo.id === 'like' ? { ...photo, location: 'Senica', unconfirmed: { location: true } } : photo);
const NEW = [{ id: 'n1', look: [1] }, { id: 'n2', look: [1, 0.2] }, { id: 'n3', look: [1, 0.4] }, { id: 'other', look: [0, 0, 0, 1] }];

const seed = async (page, photos, { language = 'en', ...settings } = {}) => {
  await page.goto('/');
  await page.evaluate(async ({ photos, language, settings }) => {
    const { storageService } = await import('/services/storageService.ts'), { createSimilarityIndex } = await import('/services/sceneEmbedding.ts');
    storageService.saveSettings({ language, storageType: 'local', ...settings });
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 300;
    canvas.getContext('2d').fillRect(0, 0, 400, 300);
    for (const [position, { look, ...photo }] of photos.entries()) {
      await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 100 - position, description: photo.id, dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, ...photo });
      if (!look) continue;
      const saved = (await storageService.loadPhotos()).find(({ id }) => id === photo.id);
      await storageService.savePhotoSimilarity(saved, createSimilarityIndex(saved, { embedding: [...look, ...Array(1024 - look.length).fill(0)], gray: Array.from({ length: 256 }, (_, i) => i % 2 ? 1 : -1), mean: 128, deviation: 50, saturation: 0.1, aspect: 1.5 }));
    }
  }, { photos, language, settings });
  await page.reload();
};
const stored = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  const { series, notInSeries, notWith, notFromSeries, location, dateOfPhoto, unconfirmed } = (await storageService.loadPhotos()).find(photo => photo.id === id);
  return JSON.parse(JSON.stringify({ series: series?.name, notInSeries, notWith, notFromSeries: notFromSeries && Object.keys(notFromSeries).length ? notFromSeries : undefined, location: location || undefined, dateOfPhoto: dateOfPhoto || undefined, unconfirmed }));
}, id);
const start = page => page.getByRole('button', { name: /^Review/ });
const nothingLeft = page => expect(start(page)).toHaveAttribute('aria-disabled', 'true');
const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const panel = page => editor(page).getByRole('region', { name: 'Review', exact: true });
/** Opens the review once everything is found; what is found later comes with the next review. */
const open = async (page, count) => { await expect(start(page)).toHaveText(`Review(${count})`); await start(page).click(); };
/** For when something else waits on the photo: then the number does not say that its series was found. */
const openLater = async (page, count) => { await page.waitForTimeout(1500); await open(page, count); };
const offer = (page, name) => panel(page).getByRole('region', { name, exact: true });
const button = (page, name) => panel(page).getByRole('button', { name, exact: true });
const description = page => editor(page).getByRole('textbox', { name: 'Description', exact: true });

test('a photo is added to the series it fits, and that can be undone in the review', async ({ page }) => {
  await seed(page, JOIN);
  await expect(start(page)).toHaveText('Review(1)');
  await start(page).click();
  await expect(description(page)).toHaveValue('like');
  const series = offer(page, 'Series');
  await expect(series).toContainText('Trip'); await expect(series).toContainText('1981 · 4 photos'); await expect(series).toContainText('AI');
  await expect(series.getByRole('button', { name: /^Enlarge/ })).toHaveCount(3);
  await series.getByRole('button', { name: 'Enlarge: t2', exact: true }).click();
  const large = page.getByRole('dialog', { name: 't2', exact: true });
  await expect(large.getByRole('img', { name: 't2' })).toBeVisible();
  await page.keyboard.press('ArrowRight'); // moves nothing behind the picture
  await expect(large).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(large).toHaveCount(0);
  await expect(series).toBeVisible(); // only the picture closed

  await button(page, 'Add to series').click();
  await expect(panel(page)).toContainText('Added to “Trip”.');
  await expect(series).toHaveCount(0);
  expect(await stored(page, 'like')).toEqual({ series: 'Trip' });
  await button(page, 'Undo').click();
  await expect(panel(page)).toContainText('The change was undone.');
  expect(await stored(page, 'like')).toEqual({});
  await expect(series).toBeVisible();
});

test('"Doesn\'t belong" is remembered, and can be undone', async ({ page }) => {
  await seed(page, JOIN);
  await start(page).click();
  await button(page, "Doesn't belong").click();
  await expect(panel(page)).toContainText('Not in “Trip”.');
  expect(await stored(page, 'like')).toEqual({ notInSeries: ['trip'] });
  await button(page, 'Undo').click();
  await expect(offer(page, 'Series')).toBeVisible();
  expect(await stored(page, 'like')).toEqual({});
  await button(page, "Doesn't belong").click();
  await expect(offer(page, 'Series')).toHaveCount(0);
  await page.reload();
  await page.waitForTimeout(800); // the suggestions are worked out again
  await nothingLeft(page);
});

test('"Another series" opens the window for this photo', async ({ page }) => {
  await seed(page, [...JOIN, { id: 'p', series: { id: 'party', name: 'Party' } }]);
  await start(page).click();
  await button(page, 'Another series').click();
  const dialog = page.getByRole('dialog', { name: 'Add to series', exact: true });
  await expect(dialog.getByRole('radio', { name: 'Existing series' })).toBeChecked();
  await dialog.getByRole('combobox').selectOption({ label: await dialog.locator('option', { hasText: 'Party' }).first().innerText() });
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => stored(page, 'like')).toEqual({ series: 'Party' });
  await button(page, 'Undo').click();
  await expect.poll(() => stored(page, 'like')).toEqual({});
});

test('the place of a series goes to the ticked photos, and the others are not asked again', async ({ page }) => {
  await seed(page, VALUE);
  await expect(start(page)).toHaveText('Review(3)'); // d and e without a place, c with a rough date
  await start(page).click();
  while (!['d', 'e'].includes(await description(page).inputValue())) await button(page, 'Skip for now').click();
  const place = offer(page, 'Place from the series'), first = await description(page).inputValue(), second = first === 'd' ? 'e' : 'd';
  await expect(place).toContainText('Senica'); await expect(place).toContainText('Trip · on 3 of 5 photos of the series');
  await expect(place.getByRole('checkbox')).toHaveCount(2);
  await expect(place.locator('figcaption').first()).toHaveText('this photo');
  await place.getByRole('checkbox', { name: `Include: ${second}`, exact: true }).uncheck();
  await button(page, 'Use for 1 photo').click();
  await expect(panel(page)).toContainText('Senica: saved for 1 photo.');
  expect((await stored(page, first)).location).toBe('Senica');
  expect(await stored(page, second)).toMatchObject({ notFromSeries: { location: 'Senica' } });
  expect((await stored(page, second)).location).toBeUndefined();
  await button(page, 'Undo').click();
  await expect.poll(async () => [(await stored(page, first)).location, (await stored(page, second)).notFromSeries]).toEqual([undefined, undefined]);
  await button(page, 'Not for these').click();
  await expect(panel(page)).toContainText('Senica: not used.');
  expect([(await stored(page, first)).notFromSeries, (await stored(page, second)).notFromSeries]).toEqual([{ location: 'Senica' }, { location: 'Senica' }]);
  // Settled together: only the rough date still waits.
  await expect(panel(page)).toContainText('Photos left: 1');
});

test('a rough date gets the exact one of its series; accepting removes the mark, undo brings it back', async ({ page }) => {
  await seed(page, VALUE.slice(0, 3));
  await start(page).click();
  const date = offer(page, 'Date from the series');
  await expect(date).toContainText('1989 → March 11, 1989');
  await button(page, 'Use for 1 photo').click();
  await expect.poll(() => stored(page, 'c')).toMatchObject({ dateOfPhoto: '1989-03-11' });
  expect((await stored(page, 'c')).unconfirmed?.date).toBeFalsy();
  await button(page, 'Undo').click();
  await expect.poll(() => stored(page, 'c')).toMatchObject({ dateOfPhoto: '1989', unconfirmed: { date: true } });
});

test('a new series is made of the ticked photos, and the rest is remembered as not in it', async ({ page }) => {
  await seed(page, NEW);
  await expect(start(page)).toHaveText('Review(3)');
  await start(page).click();
  const fresh = offer(page, 'These photos may be one series');
  await expect(fresh.getByRole('checkbox')).toHaveCount(3);
  await fresh.getByRole('checkbox').nth(1).uncheck();
  await expect(button(page, 'Make a series')).toBeEnabled();
  await fresh.getByRole('checkbox').nth(2).uncheck();
  await expect(button(page, 'Make a series')).toBeDisabled(); // one photo is no series
  await fresh.getByRole('checkbox').nth(2).check();
  const left = (await fresh.getByRole('checkbox').nth(1).getAttribute('aria-label')).slice('Include: '.length);
  await button(page, 'Make a series').click();
  const dialog = page.getByRole('dialog', { name: 'Add to series', exact: true });
  await dialog.getByRole('textbox').fill('Lake');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(dialog).toHaveCount(0);
  const all = async () => Promise.all(['n1', 'n2', 'n3'].map(async id => [id, await stored(page, id)]));
  await expect.poll(async () => (await all()).map(([id, item]) => item.series ?? (id === left && item.notInSeries?.length))).toEqual(['n1', 'n2', 'n3'].map(id => id === left ? 1 : 'Lake'));
  await button(page, 'Undo').click();
  await expect.poll(async () => (await all()).map(([, item]) => item)).toEqual([{}, {}, {}]);
  await expect(fresh).toBeVisible();
});

test('"Not a series" settles all of its photos at once, also after a reload', async ({ page }) => {
  await seed(page, NEW);
  await start(page).click();
  await button(page, 'Not a series').click();
  await expect(panel(page)).toContainText('All done.');
  const pairs = (await Promise.all(['n1', 'n2', 'n3'].map(async id => (await stored(page, id)).notWith?.length ?? 0))).sort();
  expect(pairs).toEqual([0, 1, 2]); // each pair is written once
  await page.reload();
  await page.waitForTimeout(800);
  await nothingLeft(page);
});

test('what was done on a photo is said and undone on that photo only, and ends with the review', async ({ page }) => {
  await seed(page, [...JOIN_PLACED, { id: 'dated', dateOfPhoto: '1970', unconfirmed: { date: true } }]);
  await openLater(page, 2);
  while (await description(page).inputValue() !== 'like') await button(page, 'Skip for now').click();
  await button(page, "Doesn't belong").click();
  await expect(panel(page)).toContainText('Not in “Trip”.');
  await button(page, 'Skip for now').click();
  await expect(description(page)).toHaveValue('dated');
  await expect(panel(page)).not.toContainText('Not in “Trip”.');
  await expect(button(page, 'Undo')).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(description(page)).toHaveValue('like');
  await expect(panel(page)).toContainText('Not in “Trip”.');
  await button(page, 'Undo').click();
  await expect(panel(page)).toContainText('The change was undone.');
  expect((await stored(page, 'like')).notInSeries ?? []).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByText('The change was undone.')).toHaveCount(0);
});

test('what was done is not said above the next suggestion once that is answered', async ({ page }) => {
  await seed(page, JOIN_PLACED);
  await openLater(page, 1);
  await button(page, "Doesn't belong").click();
  await expect(panel(page)).toContainText('Not in “Trip”.');
  await panel(page).getByRole('button', { name: /^Confirm: Location/ }).click();
  await expect(panel(page)).toContainText('All done.');
  await expect(panel(page)).not.toContainText('Not in “Trip”.');
});

test('an answer that is saved after the review moved on is not said on the next photo, but a failure is', async ({ page }) => {
  await seed(page, [...JOIN_PLACED, { id: 'dated', dateOfPhoto: '1970', unconfirmed: { date: true } }]);
  await openLater(page, 2);
  while (await description(page).inputValue() !== 'like') await button(page, 'Skip for now').click();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), { changePhoto } = storageService;
    storageService.changePhoto = async (...args) => { const fails = await new Promise(resolve => { window.answer = resolve; }); window.answered = true; if (fails) throw new Error('offline'); return changePhoto.apply(storageService, args); };
  });
  for (const fails of [true, false]) {
    await button(page, "Doesn't belong").click();
    await page.waitForFunction(() => Boolean(window.answer));
    await page.keyboard.press('ArrowRight');
    await expect(description(page)).toHaveValue('dated');
    await page.evaluate(fails => { const { answer } = window; window.answer = undefined; answer(fails); }, fails);
    if (fails) await expect(panel(page).getByRole('alert')).toBeVisible();
    else { await expect.poll(async () => (await stored(page, 'like')).notInSeries).toEqual(['trip']); await page.waitForTimeout(500); await expect(panel(page)).not.toContainText('Not in “Trip”.'); }
    await page.keyboard.press('ArrowLeft');
    await expect(description(page)).toHaveValue('like');
  }
  await expect(panel(page)).toContainText('Not in “Trip”.');
});

test('a rejected AI date does not come back from the series', async ({ page }) => {
  await seed(page, [...VALUE.filter(({ id }) => 'ab'.includes(id)), { id: 'guess', ...TRIP, location: 'Senica', dateOfPhoto: '1989-03-11', aiMetadata: { dateOfPhoto: { value: '1989-03-11', sourcePhotoIds: [] } } }]);
  await open(page, 1);
  await panel(page).getByRole('button', { name: /^Reject: Date Taken/ }).click();
  await expect.poll(() => stored(page, 'guess')).toEqual({ series: 'Trip', notFromSeries: { date: '1989-03-11' }, location: 'Senica' });
  await page.reload();
  await page.waitForTimeout(1500);
  await nothingLeft(page);
});

test('a save that fails for some photos says so, keeps what was saved, and can be repeated', async ({ page }) => {
  await seed(page, VALUE);
  await open(page, 3);
  while (!['d', 'e'].includes(await description(page).inputValue())) await button(page, 'Skip for now').click();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const save = storageService.changePhoto;
    let calls = 0;
    storageService.changePhoto = function (...args) { return ++calls === 2 ? Promise.reject(new Error('offline')) : save.apply(this, args); };
  });
  await button(page, 'Use for 2 photos').click();
  await expect(panel(page).getByRole('alert')).toContainText('Not saved: 1 photo.');
  await expect.poll(async () => [(await stored(page, 'd')).location, (await stored(page, 'e')).location].filter(Boolean)).toEqual(['Senica']);
  // The rest can be tried again, which only offers what is still missing.
  await expect(button(page, 'Undo')).toBeVisible();
  await button(page, 'Next photo to review').click();
  while (!await offer(page, 'Place from the series').count()) await button(page, 'Skip for now').click();
  await button(page, 'Use for 1 photo').click();
  await expect.poll(async () => [(await stored(page, 'd')).location, (await stored(page, 'e')).location]).toEqual(['Senica', 'Senica']);
  await expect(panel(page)).toContainText('Senica: saved for 2 photos.');
  // Undo takes back both tries.
  await button(page, 'Undo').click();
  await expect.poll(async () => [(await stored(page, 'd')).location, (await stored(page, 'e')).location]).toEqual([undefined, undefined]);
});

test('trying again while still offline keeps the undo of what was saved', async ({ page }) => {
  await seed(page, [...VALUE, { id: 'f', ...TRIP, dateOfPhoto: '1989-03-11' }]);
  await open(page, 4);
  while (!await offer(page, 'Place from the series').count()) await button(page, 'Skip for now').click();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const save = storageService.changePhoto;
    let calls = 0;
    storageService.changePhoto = function (...args) { calls++; return calls === 2 || calls === 3 ? Promise.reject(new Error('offline')) : save.apply(this, args); };
  });
  const places = async () => (await Promise.all(['d', 'e', 'f'].map(id => stored(page, id)))).filter(item => item.location).length;
  await button(page, 'Use for 3 photos').click();
  await expect(panel(page).getByRole('alert')).toContainText('Senica: saved for 1 photo. Not saved: 2 photos.');
  await button(page, 'Next photo to review').click();
  while (!await offer(page, 'Place from the series').count()) await button(page, 'Skip for now').click();
  await button(page, 'Use for 2 photos').click();
  await expect(panel(page).getByRole('alert')).toContainText('Not saved: 2 photos.');
  expect(await places()).toBe(1);
  await button(page, 'Undo').click();
  await expect.poll(places).toBe(0);
});

test('a save that fails altogether offers nothing to undo and keeps the suggestion', async ({ page }) => {
  await seed(page, JOIN);
  await open(page, 1);
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.changePhoto = () => Promise.reject(new Error('offline')); });
  await button(page, 'Add to series').click();
  await expect(panel(page).getByRole('alert')).toContainText('Not saved: 1 photo.');
  await expect(button(page, 'Undo')).toHaveCount(0);
  await expect(button(page, 'Add to series')).toBeEnabled();
});

test('someone else put the photo in a series meanwhile: nothing is overwritten', async ({ page }) => {
  await seed(page, JOIN);
  await start(page).click();
  await expect(offer(page, 'Series')).toBeVisible();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const photo = (await storageService.loadPhotos()).find(({ id }) => id === 'like');
    await storageService.savePhoto({ ...photo, series: { id: 'party', name: 'Party' } });
  });
  await button(page, 'Add to series').click();
  await expect(offer(page, 'Series')).toHaveCount(0);
  expect(await stored(page, 'like')).toEqual({ series: 'Party' });
});

const elsewhere = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  await storageService.savePhoto({ ...(await storageService.loadPhotos()).find(photo => photo.id === id), series: { id: 'party', name: 'Party' } });
}, id);

test('"Another series" and "Make a series" leave a photo where somebody else put it meanwhile', async ({ page }) => {
  await seed(page, [...JOIN, { id: 'p', series: { id: 'party', name: 'Party' } }]);
  await open(page, 1);
  await button(page, 'Another series').click();
  const dialog = page.getByRole('dialog', { name: 'Add to series', exact: true });
  await dialog.getByRole('radio', { name: 'New series' }).check();
  await dialog.getByRole('textbox').fill('Lake');
  await elsewhere(page, 'like');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(panel(page)).toContainText('Somebody else changed 1 photo meanwhile');
  expect(await stored(page, 'like')).toEqual({ series: 'Party' });
  await expect(offer(page, 'Series')).toHaveCount(0);
});

test('a new series says how many photos it got, and leaves out the one that somebody else took', async ({ page }) => {
  await seed(page, NEW);
  await open(page, 3);
  await button(page, 'Make a series').click();
  const dialog = page.getByRole('dialog', { name: 'Add to series', exact: true });
  await dialog.getByRole('textbox').fill('Lake');
  await elsewhere(page, 'n3');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(panel(page)).toContainText('Added to “Lake”: 2 photos. Somebody else changed 1 photo meanwhile');
  expect((await Promise.all(['n1', 'n2', 'n3'].map(id => stored(page, id)))).map(({ series }) => series)).toEqual(['Lake', 'Lake', 'Party']);
});

test('opening and cancelling the window keeps the undo of the step before', async ({ page }) => {
  await seed(page, [{ id: 'q', look: [1, 0.5], series: { id: 'party', name: 'Party' } }, ...JOIN]);
  await open(page, 1);
  await button(page, "Doesn't belong").click(); // now the other series is offered
  await button(page, 'Another series').click();
  await page.getByRole('dialog', { name: 'Add to series', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
  await button(page, 'Undo').click();
  await expect(panel(page)).toContainText('The change was undone.');
});

test('text typed on the photo is kept when a suggestion is answered', async ({ page }) => {
  await seed(page, JOIN);
  await start(page).click();
  await description(page).fill('By the lake');
  await button(page, 'Add to series').click();
  await expect(panel(page)).toContainText('Added to “Trip”.');
  await expect(description(page)).toHaveValue('By the lake');
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const { description, series } = (await storageService.loadPhotos()).find(({ id }) => id === 'like');
    return [description, series?.name];
  })).toEqual(['By the lake', 'Trip']);
});

test('on a phone, in Slovak, pictures and answers fit', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page, [...VALUE, ...NEW], { language: 'sk' });
  const begin = page.getByRole('button', { name: /^Kontrola/ });
  await expect(begin).toHaveText('Kontrola(6)');
  await begin.click();
  const review = page.getByRole('region', { name: 'Kontrola', exact: true });
  for (const [title, answers] of [['Miesto zo série', ['Použiť (2 fotky)', 'Nie pre tieto']], ['Tieto fotky môžu byť jedna séria', ['Vytvoriť sériu', 'Nie je to séria']]]) {
    const part = review.getByRole('region', { name: title, exact: true });
    for (let step = 0; step < 8 && !await part.count(); step++) { await review.getByRole('button', { name: 'Zatiaľ preskočiť', exact: true }).click(); await page.waitForTimeout(100); }
    await part.scrollIntoViewIfNeeded();
    const outer = await review.boundingBox();
    for (const name of answers) {
      const box = await part.getByRole('button', { name, exact: true }).boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(outer.x); expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width);
    }
    await page.screenshot({ path: `test-results/series-phone-${answers.length}-${title.length}.png` });
  }
});

test('when the rules cannot be loaded nothing breaks, and the suggestions come once they can', async ({ page }) => {
  let offline = true, refused = 0;
  await page.route('**/utils/seriesSuggestions.ts*', route => offline ? (refused++, route.abort('internetdisconnected')) : route.continue());
  await seed(page, JOIN);
  await expect.poll(() => refused).toBeGreaterThan(0);
  await expect(page.getByRole('img', { name: 'like', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await nothingLeft(page);
  offline = false;
  await expect(start(page)).toHaveText('Review(1)', { timeout: 20_000 });
});
