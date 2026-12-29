import { test, expect } from '@playwright/test';

const MODEL = 'sface-2021dec-0ba9fbfa-yunet5-v1';
const vector = (...values) => { const norm = Math.hypot(...values); return [...values.map(value => value / norm), ...Array(128 - values.length).fill(0)]; };
const face = (id, x, embedding) => ({ id, x, y: 20, width: 20, height: 40, confidence: 0.95, embedding });
const faces = (...list) => ({ modelId: MODEL, faces: list });
const ANNA = vector(1), PETER = vector(0, 1), STRANGER = vector(0, 0, 0, 1);
const tag = (id, name, x, more = {}) => ({ id, name, x, y: 40, ...more });
const PHOTOS = [
  { id: 'reference', people: ['Anna', 'Peter'], faceTags: [tag('a', 'Anna', 20), tag('p', 'Peter', 70)], faceRecognition: faces(face('1', 10, ANNA), face('2', 60, PETER)) },
  // Two people to recognize and a stranger; Anna is already named on the photo, without her face.
  { id: 'group', people: ['Anna'], faceRecognition: faces(face('1', 5, vector(1, 0.2)), face('2', 35, vector(0.2, 1)), face('3', 65, STRANGER)) },
  { id: 'tagged', people: ['Anna'], faceTags: [tag('t', 'Anna', 20)], faceRecognition: faces(face('1', 10, vector(1, 0.1))) },
  { id: 'alone', dateOfPhoto: '1970', faceRecognition: faces(face('1', 40, vector(0.1, 1))) },
  { id: 'dated', dateOfPhoto: '1961', unconfirmed: { date: true } },
];
const seed = async (page, photos = PHOTOS, language = 'en') => {
  await page.goto('/');
  await page.evaluate(async ({ photos, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 200;
    const context = canvas.getContext('2d');
    context.fillStyle = '#786a55'; context.fillRect(0, 0, 400, 200);
    context.fillStyle = '#e0bd98'; for (const x of [60, 180, 300]) { context.beginPath(); context.arc(x, 80, 30, 0, 7); context.fill(); }
    for (const [position, photo] of photos.entries()) {
      await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: position, description: photo.id, dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, ...photo });
      if (photo.faceRecognition) await storageService.saveFaceRecognition((await storageService.loadPhotos()).find(item => item.id === photo.id), photo.faceRecognition);
    }
  }, { photos, language });
  await page.reload();
};
const stored = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos()).find(photo => photo.id === id);
}, id);
const start = page => page.getByRole('button', { name: /^Review/ });
const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const panel = page => editor(page).getByRole('region', { name: 'Review', exact: true });
const next = page => panel(page).getByRole('button', { name: /^(Skip for now|Next photo to review)$/ }).click();
const description = page => editor(page).getByRole('textbox', { name: 'Description', exact: true });
const button = (page, name) => panel(page).getByRole('button', { name });

test('recognized faces without a tag are reviewed: confirmed ones are tagged, wrong ones never come back', async ({ page }) => {
  await seed(page);
  await expect(start(page)).toHaveText('Review(3)');
  await page.getByRole('button', { name: 'Choose what to review', exact: true }).click();
  const types = page.getByRole('group', { name: 'Choose what to review', exact: true });
  await expect(types.locator('label').filter({ hasText: 'Recognized faces without a tag' })).toHaveText('Recognized faces without a tag2');
  for (const name of ['AI suggestions', 'Unconfirmed details']) await types.getByRole('checkbox', { name, exact: true }).setChecked(false);
  await types.getByRole('checkbox', { name: 'Recognized faces without a tag', exact: true }).check();
  await expect(start(page)).toHaveText('Review: AI suggestions – Recognized faces without a tag(2)');
  await page.keyboard.press('Escape');

  await start(page).click();
  if (await description(page).inputValue() !== 'group') await next(page);
  await expect(description(page)).toHaveValue('group');
  await expect(button(page, /^Confirm: Recognized face, /)).toHaveCount(2); // not the stranger
  await button(page, /^Confirm: Recognized face, Anna/).click();
  await expect(button(page, /^Confirm: Recognized face, /)).toHaveCount(1);
  await expect.poll(async () => (await stored(page, 'group')).faceTags.map(({ name, x, y, aiSuggested }) => ({ name, x, y, aiSuggested }))).toEqual([{ name: 'Anna', x: 15, y: 40, aiSuggested: undefined }]);
  expect((await stored(page, 'group')).people).toEqual(['Anna']); // not twice
  await button(page, /^Not this person: Peter/).click();
  await expect(panel(page)).toContainText('Everything chosen for review on this photo is confirmed.');
  await expect.poll(async () => (await stored(page, 'group')).rejectedFaces).toEqual([{ x: 45, y: 40, name: 'Peter' }]);
  expect((await stored(page, 'group')).faceTags).toHaveLength(1);

  await next(page);
  await expect(description(page)).toHaveValue('alone');
  await expect(button(page, /^Confirm: Recognized face, Peter/)).toBeVisible(); // turned down on the other photo only
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(start(page)).toHaveText('Review: AI suggestions – Recognized faces without a tag(1)');
});

test('a suggested name that was removed does not come back as a recognized face', async ({ page }) => {
  await seed(page, [PHOTOS[0], { id: 'suggested', people: ['Peter'], faceTags: [tag('s', 'Peter', 20, { aiSuggested: true, aiAddedPerson: true })], faceRecognition: faces(face('1', 10, vector(0.1, 1))) }]);
  await expect(start(page)).toHaveText('Review(1)');
  await start(page).click();
  await editor(page).getByRole('button', { name: /^Remove.*Peter/ }).first().click();
  await expect.poll(async () => { const photo = await stored(page, 'suggested'); return [photo.faceTags, photo.people, photo.rejectedFaces]; }).toEqual([[], [], [{ x: 20, y: 40, name: 'Peter' }]]);
  await page.keyboard.press('Escape');
  await expect(start(page)).toHaveAttribute('aria-disabled', 'true');
  await page.waitForTimeout(600); // the faces are compared again
  await expect(start(page)).toHaveAttribute('aria-disabled', 'true');
});

test('a newly tagged face is found on other photos without a reload', async ({ page }) => {
  await seed(page, [{ id: 'first', faceRecognition: faces(face('1', 10, ANNA)) }, { id: 'second', faceRecognition: faces(face('1', 40, vector(1, 0.1))) }]);
  await expect(start(page)).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('img', { name: 'first', exact: true }).click();
  await editor(page).getByRole('button', { name: 'AI Suggestions', exact: false }).click();
  await editor(page).getByRole('button', { name: /^Detected face 1/ }).last().click();
  await editor(page).getByRole('combobox', { name: 'Who is this?', exact: true }).fill('Anna');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await stored(page, 'first')).faceTags.length).toBe(1);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await expect(start(page)).toHaveText('Review(1)');
});

test('who reviewed no AI suggestions before does not get the new types, others do', async ({ page }) => {
  await seed(page);
  const count = async (leftOut, key = 'ftb-review-left-out') => {
    await page.evaluate(({ leftOut, key }) => { for (const old of ['', '-2', '-3']) localStorage.removeItem(`ftb-review-left-out${old}`); localStorage.setItem(key, JSON.stringify(leftOut)); }, { leftOut, key });
    await page.reload();
    return start(page);
  };
  await expect(await count(['ai:dateOfPhoto', 'ai:location', 'ai:person', 'ai:description'])).toHaveText('Review: Unconfirmed details(1)');
  await expect(await count(['family:dateOfPhoto', 'family:location', 'family:person'])).toHaveText('Review: AI suggestions(2)');
  // From when faces were a type and series were not.
  const ai = ['ai:dateOfPhoto', 'ai:location', 'ai:person', 'ai:face', 'ai:description'], series = page.getByRole('group', { name: 'Choose what to review', exact: true }).getByRole('checkbox', { name: 'Series', exact: true });
  for (const [leftOut, on] of [[ai, false], [ai.slice(1), true]]) {
    await count(leftOut, 'ftb-review-left-out-2');
    await page.getByRole('button', { name: 'Choose what to review', exact: true }).click();
    await expect(series).toBeChecked({ checked: on });
  }
});

test('on a phone the face, the name and both answers fit', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page, PHOTOS.slice(0, 2), 'sk');
  await page.getByRole('button', { name: /^Kontrola/ }).click();
  const review = page.getByRole('region', { name: 'Kontrola', exact: true });
  const reject = review.getByRole('button', { name: /^Niekto iný: / }).first();
  await reject.scrollIntoViewIfNeeded();
  const outer = await review.boundingBox();
  for (const item of [reject, review.getByRole('button', { name: /^Potvrdiť: Rozpoznaná tvár/ }).first()]) {
    const box = await item.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(outer.x);
    expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width);
  }
});

test('the archive-wide comparison agrees with the one in the editor, step by step, and stays responsive', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto('/');
  const result = await page.evaluate(async MODEL => {
    const { ArchiveFaceMatcher } = await import('/utils/recognizedFaces.ts');
    const { buildFaceReferences, suggestFace } = await import('/utils/faceMatching.ts');
    let state = 7;
    const random = () => (state = state * 16807 % 2147483647) / 2147483647 - 0.5;
    const unit = values => { const norm = Math.hypot(...values); return values.map(value => value / norm); };
    const make = (people, count, noise) => {
      const centres = Array.from({ length: people }, () => unit(Array.from({ length: 128 }, random)));
      return Array.from({ length: count }, (_, index) => {
        const faces = [0, 1, 2, 3].map(slot => { const who = Math.floor((random() + 0.5) * people); const centre = centres[who];
          return { who, face: { id: `f${slot}`, x: slot * 25, y: 10, width: 20, height: 20, confidence: 0.9, embedding: unit(centre.map(value => value + noise * random())) } }; });
        return { id: `p${index}`, people: [], faceRecognition: { modelId: MODEL, faces: faces.map(item => item.face) },
          faceTags: faces.filter((_, slot) => index % 2 && slot < 2).map(({ who, face }) => ({ id: `${index}-${face.id}`, name: `Person ${who}`, x: face.x + 10, y: 20 })) };
      });
    };
    const pause = () => new Promise(resolve => setTimeout(resolve, 0));
    const compare = (matcher, photos) => {
      let found = 0, different = 0;
      for (const photo of photos) {
        const references = buildFaceReferences(photos, [], MODEL, photo.id);
        const got = matcher.suggest(photo);
        for (const { face, person } of got) { found++; const match = suggestFace(face, references); if (match?.name !== person.name || Math.abs(match.similarity - person.similarity) > 1e-9) different++; }
        // Everyone the editor would name is offered once, unless already tagged.
        const names = new Set(photo.faceRecognition.faces.filter(face => !photo.faceTags.some(tag => tag.x >= face.x && tag.x <= face.x + 20)).map(face => suggestFace(face, references)?.name).filter(Boolean));
        for (const tag of photo.faceTags) names.delete(tag.name);
        if (names.size !== got.length) different++;
      }
      return { found, different };
    };
    const photos = make(12, 60, 0.13);
    const matcher = new ArchiveFaceMatcher(MODEL);
    await matcher.update(photos, [], pause, () => false);
    const first = compare(matcher, photos);
    const changed = photos.map((photo, index) => index === 0 ? { ...photo, faceTags: [{ id: 'new', name: 'Someone new', x: 10, y: 20 }] } : index === 1 ? { ...photo, faceTags: [] } : photo);
    await matcher.update(changed, [], pause, () => false);
    const second = compare(matcher, changed);

    const large = make(200, 1600, 0.13), big = new ArchiveFaceMatcher(MODEL);
    let longest = 0, last = performance.now();
    const began = last;
    await big.update(large, [], async () => { longest = Math.max(longest, performance.now() - last); await pause(); last = performance.now(); }, () => false);
    const all = performance.now() - began;
    const again = performance.now();
    await big.update(large.map((photo, index) => index ? photo : { ...photo, faceTags: [{ id: 'x', name: 'X', x: 10, y: 20 }] }), [], pause, () => false);
    return { first, second, all, longest, oneMore: performance.now() - again };
  }, MODEL);
  console.log(JSON.stringify(result));
  expect(result.first.found).toBeGreaterThan(20);
  expect(result.first.different).toBe(0);
  expect(result.second.different).toBe(0);
  expect(result.oneMore).toBeLessThan(result.all);
});

test('nobody is suggested on a photo taken before their birth or after their death', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async MODEL => {
    const { ArchiveFaceMatcher, livedAtPhoto } = await import('/utils/recognizedFaces.ts');
    const { applyAutomaticPhotoSuggestions } = await import('/utils/automaticPhotoSuggestions.ts');
    const pavol = { birthDate: '1946-05-02', deathDate: '2016' };
    const lived = [['1925'], ['1945'], ['1946'], ['2016-12'], ['2017'], [''], ['1941', { date: true }], ['1940', { date: true }], ['2021', { date: true }], ['2022', { date: true }]]
      .map(([dateOfPhoto, unconfirmed]) => livedAtPhoto({ dateOfPhoto, unconfirmed }, pavol));
    lived.push(livedAtPhoto({ dateOfPhoto: '1925' }, { birthDate: '--05' }), livedAtPhoto({ dateOfPhoto: '1925' }, undefined));
    // An AI's date is a guess as well, until someone changes it.
    lived.push(livedAtPhoto({ dateOfPhoto: '1942', aiMetadata: { dateOfPhoto: { value: '1942', sourcePhotoIds: [] } } }, pavol));

    const vector = (a, b) => { const norm = Math.hypot(a, b); return [a / norm, b / norm, ...Array(126).fill(0)]; };
    const photo = (id, dateOfPhoto, embedding, more = {}) => ({ id, dateOfPhoto, people: [], faceTags: [], ...more,
      faceRecognition: { modelId: MODEL, faces: [{ id: 'f', x: 10, y: 10, width: 20, height: 20, confidence: 0.9, embedding }] } });
    const people = [{ id: 'son', name: 'Pavol', ...pavol }, { id: 'father', name: 'Ján', birthDate: '1900', deathDate: '1970' }];
    const tagged = (id, name, embedding) => photo(id, '1960', embedding, { people: [name], faceTags: [{ id, name, x: 20, y: 20 }] });
    // The unknown face looks most like the son, and quite like the father.
    const archive = [tagged('r1', 'Pavol', vector(1, 0)), tagged('r2', 'Ján', vector(0.5, 1))];
    const matcher = new ArchiveFaceMatcher(MODEL);
    const unknown = Object.fromEntries(['1925', '1960', '1990', '2020'].map(date => [date, photo(date, date, vector(1, 0.3))]));
    await matcher.update([...archive, ...Object.values(unknown)], people, async () => {}, () => false);
    const names = date => matcher.suggest(unknown[date]).map(item => item.person.name);
    const automatic = date => applyAutomaticPhotoSuggestions({ ...unknown[date], autoSuggestions: { faces: true, metadata: false } }, archive, people, { faces: true, metadata: false }).people;
    return { lived, names: ['1925', '1960', '1990', '2020'].map(names), automatic: ['1925', '1960', '2020'].map(automatic) };
  }, MODEL);
  expect(result.lived).toEqual([false, false, true, true, false, true, true, false, true, false, true, true, true]);
  expect(result.names).toEqual([['Ján'], ['Pavol'], ['Pavol'], []]);
  expect(result.automatic).toEqual([['Ján'], ['Pavol'], []]);
});

test('named people show their face too, next to other things to review', async ({ page }) => {
  await seed(page, [{ id: 'mixed', dateOfPhoto: '1961', location: 'Senica', people: ['Anna', 'Peter', 'Eva', 'Jana'],
    unconfirmed: { date: true, location: true, people: [{ name: 'Anna' }, { name: 'Eva' }, { name: 'Jana' }] },
    faceTags: [tag('a', 'Anna', 16), tag('p', 'Peter', 45, { aiSuggested: true }), tag('e', 'Eva', 75)],
    // Anna's tag lies in two detected faces, nearer to the middle of the first; nothing was detected at Eva's.
    faceRecognition: faces(face('2', 14, STRANGER), face('1', 5, ANNA), face('3', 35, PETER)) }]);
  await start(page).click();
  const row = text => panel(page).getByRole('listitem').filter({ hasText: text });
  await expect(panel(page).getByRole('listitem')).toHaveCount(6);
  // Which point of the photo, in percent of its width, is in the middle of the cutout.
  const middle = text => row(text).locator('img').evaluate(image => {
    const frame = image.parentElement.getBoundingClientRect(), whole = image.getBoundingClientRect();
    return Math.round((frame.x + frame.width / 2 - whole.x) / whole.width * 100);
  });
  await expect.poll(() => middle('Anna')).toBe(15);
  await expect.poll(() => middle('Peter')).toBe(45);
  await expect.poll(() => middle('Eva')).toBe(75);
  for (const text of ['Jana', '1961', 'Senica']) await expect(row(text).locator('img')).toHaveCount(0); // nobody marked where Jana is
});

test('a face that nobody in the archive clearly matches is compared within its series', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(async ({ MODEL }) => {
    const { ArchiveFaceMatcher } = await import('/utils/recognizedFaces.ts');
    const unit = (...values) => { const norm = Math.hypot(...values); return [...values.map(value => value / norm), ...Array(128 - values.length).fill(0)]; };
    const like = (...parts) => [...parts, Math.sqrt(1 - parts.reduce((sum, part) => sum + part * part, 0))]; // so similar to Anna, Peter, Eva
    const face = (id, x, look) => ({ id, x, y: 20, width: 20, height: 40, confidence: 0.95, embedding: unit(...look) });
    const photo = (id, series, faces, more = {}) => ({ id, series: series && { id: series, name: series }, originalUrl: 'x', fileName: id, description: '', dateOfPhoto: '', people: [], tags: [], faceTags: [], uploadDate: 1, isRestoring: false, faceRecognition: { modelId: MODEL, faces }, ...more });
    const named = (id, series, name, look) => photo(id, series, [face('1', 10, look)], { people: [name], faceTags: [{ id: `${id}-t`, name, x: 20, y: 40 }] });
    const anna = named('anna', 'trip', 'Anna', [1]), peter = named('peter', 'trip', 'Peter', [0, 1]), eva = named('eva', 'party', 'Eva', [0, 0, 1]);
    const names = async (subject, others = [anna, peter, eva]) => {
      const matcher = new ArchiveFaceMatcher(MODEL);
      await matcher.update([...others, subject], [], () => Promise.resolve(), () => false);
      return matcher.suggest(subject).map(({ person }) => person.name).join();
    };
    const one = (look, more, series = 'trip') => photo('x', series, [face('1', 40, look)], more);
    return {
      inSeries: await names(one(like(0.45, 0.2, 0))), noSeries: await names(one(like(0.45, 0.2, 0), {}, null)), otherSeries: await names(one(like(0, 0, 0.45))),
      tooLow: await names(one(like(0.39, 0, 0))), nearTie: await names(one(like(0.45, 0.36, 0))), lead: await names(one(like(0.47, 0.36, 0))),
      // Somebody elsewhere in the archive reaches the present limit: the series is not asked, also when that is a near tie.
      elsewhere: await names(one(like(0.45, 0, 0.6))), tieElsewhere: await names(one(like(0.5, 0, 0.56))),
      rejected: await names(one(like(0.45, 0, 0), { rejectedFaces: [{ x: 50, y: 40, name: 'Anna' }] })),
      rejectedElsewhere: await names(one(like(0.45, 0, 0.6), { rejectedFaces: [{ x: 50, y: 40, name: 'Eva' }] })),
      alreadyTagged: await names(photo('x', 'trip', [face('1', 10, [1]), face('2', 60, like(0.45, 0, 0))], { people: ['Anna'], faceTags: [{ id: 't', name: 'Anna', x: 20, y: 40 }] })),
      twice: await names(photo('x', 'trip', [face('1', 10, like(0.45, 0, 0)), face('2', 60, like(0.5, 0, 0))])),
    };
  }, { MODEL })).toEqual({ inSeries: 'Anna', noSeries: '', otherSeries: '', tooLow: '', nearTie: '', lead: 'Anna', elsewhere: 'Eva', tieElsewhere: '', rejected: '', rejectedElsewhere: 'Anna', alreadyTagged: '', twice: 'Anna' });
});
