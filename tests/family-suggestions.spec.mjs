import { test, expect } from '@playwright/test';
import { addressOf, archive, letter, openCloudApp, photo, PROJECT, TREE } from './cloud-app.mjs';

const suggestion = (id, extra = {}) => ({ id, kind: 'photo', targetId: 'one', field: 'date', value: '1951', by: addressOf('eva'), byPersonId: 'cousin', createdAt: 5, status: 'waiting', ...extra });
const suggested = (...list) => archive({ suggestions: Object.fromEntries(list.map(item => [item.id, item])) });
const RELATIVE = { user: 'eva', role: 'relative', personId: 'cousin' };
const EDITOR = { user: 'anna', role: 'editor', personId: 'me' };

test.describe('what a confirmed suggestion changes', () => {
  /** Runs `body` in the page with the modules under test. */
  const run = async (page, body, arg) => {
    await page.goto('/');
    return page.evaluate(async ([source, arg]) => {
      const modules = Object.assign({}, await import('/utils/familySuggestions.ts'), await import('/utils/personDirectory.ts'));
      return new Function('m', 'arg', `return (${source})(m, arg)`)(modules, arg);
    }, [body.toString(), arg]);
  };

  test('a date replaces the recorded one, and nobody is unsure about it any more', async ({ page }) => {
    const before = photo('one', { dateOfPhoto: '1950', location: 'Nitra', unconfirmed: { date: true, location: true }, aiMetadata: { dateOfPhoto: { value: '1950' }, location: { value: 'Nitra' } } });
    const after = await run(page, (m, [before, suggestion]) => m.applyToPhoto(before, suggestion), [before, suggestion('s')]);
    expect(after).toMatchObject({ dateOfPhoto: '1951', location: 'Nitra', unconfirmed: { date: false, location: true }, aiMetadata: { location: { value: 'Nitra' } } });
    expect(after.aiMetadata.dateOfPhoto).toBeUndefined();
  });

  test('a description replaces the recorded one', async ({ page }) => {
    const before = photo('one', { description: 'Garden', aiMetadata: { description: { value: 'Garden' } } });
    const after = await run(page, (m, [before, suggestion]) => m.applyToPhoto(before, suggestion), [before, suggestion('s', { field: 'description', value: 'Orchard' })]);
    expect(after.description).toBe('Orchard');
    expect(after.aiMetadata.description).toBeUndefined();
  });

  test('a person is put on the photo once', async ({ page }) => {
    const someone = suggestion('s', { field: 'person', value: 'Uncle Novák', personId: 'uncle' });
    const [once, twice, unlinked] = await run(page, (m, [before, someone]) => {
      const once = m.applyToPhoto(before, someone), { personId, ...named } = someone;
      return [once, m.applyToPhoto(once, someone), m.applyToPhoto(before, named)];
    }, [photo('one'), someone]);
    expect(once).toMatchObject({ people: ['Uncle Novák'], personIds: ['uncle'] });
    expect(twice).toEqual(once);
    expect(unlinked.people).toEqual(['Uncle Novák']);
    expect(unlinked.personIds).toBeUndefined();
  });

  test('a document gets the new value and keeps its pages', async ({ page }) => {
    const before = letter('letter', { date: '1940', unconfirmed: { date: true } });
    const after = await run(page, (m, [before, suggestion]) => m.applyToDocument(before, suggestion), [before, suggestion('s', { kind: 'document', targetId: 'letter' })]);
    expect(after).toEqual({ ...before, date: '1951', unconfirmed: { date: false } });
  });

  test('a birth date keeps everything else about the person', async ({ page }) => {
    const tree = structuredClone(TREE);
    Object.assign(tree.people[1], { living: true, descriptionName: 'Dad', maidenName: 'X', locations: ['Nitra'], birthDate: '1930' });
    const after = await run(page, (m, [tree, suggestion]) => m.applyToPerson(tree, suggestion), [tree, suggestion('s', { kind: 'person', targetId: 'father', field: 'birthDate', value: '1931-02' })]);
    expect(after.people[1]).toEqual({ ...tree.people[1], birthDate: '1931-02' });
    expect(after.rootId).toBe('me');
  });

  test('a date of death ends "still living"', async ({ page }) => {
    const tree = structuredClone(TREE);
    tree.people[1].living = true;
    const after = await run(page, (m, [tree, suggestion]) => m.applyToPerson(tree, suggestion), [tree, suggestion('s', { kind: 'person', targetId: 'father', field: 'deathDate', value: '1999' })]);
    expect(after.people[1].deathDate).toBe('1999');
    expect(after.people[1].living).toBeUndefined();
  });

  test('a new name is split like a typed one', async ({ page }) => {
    const after = await run(page, (m, [tree, suggestion]) => m.applyToPerson(tree, suggestion), [TREE, suggestion('s', { kind: 'person', targetId: 'father', field: 'name', value: 'Karol Novák' })]);
    expect(after.people[1]).toMatchObject({ name: 'Karol Novák', firstName: 'Karol', lastName: 'Novák' });
  });

  test('an unsure one keeps the doubt, unless the editor says that it is certain', async ({ page }) => {
    const before = photo('one', { dateOfPhoto: '1950' }), paper = letter('letter', { date: '1940' });
    const [unsure, certain, letterUnsure, letterCertain] = await run(page, (m, [photo, letter, date, place]) => [
      m.applyToPhoto(photo, date), m.applyToPhoto(photo, date, { certain: true }), m.applyToDocument(letter, place), m.applyToDocument(letter, place, true)],
    [before, paper, suggestion('s', { unsure: true }), suggestion('s', { kind: 'document', targetId: 'letter', field: 'location', value: 'Nitra', unsure: true })]);
    expect(unsure).toMatchObject({ dateOfPhoto: '1951', unconfirmed: { date: true } });
    expect(certain.dateOfPhoto).toBe('1951');
    expect(certain.unconfirmed?.date ?? false).toBe(false);
    expect(letterUnsure).toMatchObject({ location: 'Nitra', unconfirmed: { location: true } });
    expect(letterCertain).toEqual({ ...paper, location: 'Nitra' });
  });

  test('an unsure person is marked, but not one whom the family named already, and a namesake is someone else', async ({ page }) => {
    const people = [{ id: 'a1', name: 'Anna' }, { id: 'a2', name: 'Anna' }, { id: 'eva', name: 'Eva' }];
    const who = (value, personId) => suggestion('s', { field: 'person', value, personId, unsure: true });
    const marks = await run(page, (m, [photo, people, list]) => { const index = m.indexPeople(people); return list.map(item => m.applyToPhoto(photo, item, { index }).unconfirmed?.people ?? []); },
      [photo('one', { people: ['Anna', 'Eva'], personIds: ['a1'] }), people, [who('Ján'), who('Eva', 'eva'), who('Anna', 'a1'), who('Anna', 'a2')]]);
    expect(marks).toEqual([[{ name: 'Ján' }], [], [], [{ name: 'Anna', personId: 'a2' }]]);
    const settled = await run(page, (m, [photo, item]) => m.applyToPhoto(photo, item, { certain: true }),
      [photo('one', { people: ['Ján'], unconfirmed: { people: [{ name: 'Ján' }] } }), who('Ján')]);
    expect(settled.unconfirmed.people).toEqual([]);
    const suggestedOnly = photo('one', { people: ['Ján'], faceTags: [{ id: 'f', name: 'Ján', x: 1, y: 1, aiSuggested: true, aiAddedPerson: true }] });
    expect((await run(page, (m, [photo, item]) => m.applyToPhoto(photo, item), [suggestedOnly, who('Ján')])).unconfirmed.people).toEqual([{ name: 'Ján' }]);
  });

  test('an unsure one does not put doubt on the same value that the family entered', async ({ page }) => {
    const entered = photo('one', { dateOfPhoto: '1951' }), paper = letter('letter', { date: '1951' });
    expect(await run(page, (m, [photo, letter, date]) => [m.applyToPhoto(photo, date) === photo, m.applyToDocument(letter, date) === letter], [entered, paper, suggestion('s', { unsure: true })])).toEqual([true, true]);
  });

  test('a date entered over a suggestion that was not seen gets neither the suggestion nor its mark', async ({ page }) => {
    const before = photo('one', { dateOfPhoto: '' });
    const latest = { ...before, dateOfPhoto: '1975', aiMetadata: { dateOfPhoto: { value: '1975', sourcePhotoIds: [] } }, unconfirmed: { date: true, location: true } };
    await page.goto('/');
    const after = await page.evaluate(async args => (await import('/utils/photoChanges.ts')).rebasePhoto(...args), [latest, before, { ...before, dateOfPhoto: '1960' }]);
    expect(after).toMatchObject({ dateOfPhoto: '1960', aiMetadata: {} });
    expect(after.unconfirmed).toEqual({ location: true });
  });

  test('a message changes nothing', async ({ page }) => {
    const same = await run(page, (m, [photo, letter, tree, other]) => [m.applyToPhoto(photo, other) === photo, m.applyToDocument(letter, other) === letter, m.applyToPerson(tree, other) === tree],
      [photo('one'), letter('letter'), TREE, suggestion('s', { field: 'other', value: 'Upside down' })]);
    expect(same).toEqual([true, true, true]);
  });

  test('a damaged record is not a suggestion', async ({ page }) => {
    const good = suggestion('s', { reason: 'Album' });
    const bad = [null, 'x', {}, { ...good, kind: 'member' }, { ...good, field: 'birthDate' }, { ...good, value: '' }, { ...good, value: 'spring' }, { ...good, status: 'x' }, { ...good, by: 1 }, { ...good, targetId: '' }];
    const [parsed, ...refused] = await run(page, (m, list) => list.map(m.parseFamilySuggestion), [good, ...bad]);
    expect(parsed).toEqual(good);
    const marked = [{ ...good, unsure: true }, { ...good, unsure: 'yes' }, { ...good, field: 'description', unsure: true }];
    expect(await run(page, (m, list) => list.map(item => m.parseFamilySuggestion(item).unsure), marked)).toEqual([true, undefined, undefined]);
    expect(refused).toEqual(bad.map(() => null));
  });
});

const openPhoto = page => page.getByRole('link', { name: /Garden/ }).first().click();
const suggest = page => page.getByRole('button', { name: 'Suggest a correction', exact: true }).click();
const form = page => page.getByRole('dialog', { name: 'Suggest a correction', exact: true });
const list = records => Object.values(records.suggestions || {});

test.describe('a relative', () => {
  test('sends a year, sees it among their suggestions and takes it back', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...RELATIVE, data: suggested(suggestion('theirs', { by: addressOf('jan'), value: '1977' })) });
    await openPhoto(page);
    await suggest(page);
    await form(page).getByRole('radio', { name: 'Date', exact: true }).check();
    await form(page).getByRole('spinbutton', { name: 'It should be year' }).fill('1951');
    await form(page).getByRole('textbox', { name: 'How do you know? (optional)' }).fill('Written on the back');
    await form(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(form(page).getByRole('status')).toHaveText('Sent. Someone in the family will check it.');
    const mine = list(records).find(item => item.by === addressOf('eva'));
    expect(mine).toEqual({ id: expect.any(String), kind: 'photo', targetId: 'one', field: 'date', value: '1951', reason: 'Written on the back', by: addressOf('eva'), byPersonId: 'cousin', createdAt: expect.any(Number), status: 'waiting' });
    expect(records.photos.one.dateOfPhoto).toBe('1950');
    const sent = form(page).getByRole('list', { name: 'Your suggestions' }).getByRole('listitem');
    await expect(sent).toHaveCount(1); // not what others sent
    await expect(sent).toContainText('1951');
    await expect(sent).toContainText('Waiting');
    await sent.getByRole('button', { name: /^Take back/ }).click();
    await expect(sent).toHaveCount(0);
    expect(list(records).map(item => item.id)).toEqual(['theirs']);
  });

  test('sees what became of their suggestions', async ({ page }) => {
    const decided = { decidedBy: addressOf('anna'), decidedAt: 9 };
    await openCloudApp(page, { ...RELATIVE, data: suggested(suggestion('a', { status: 'confirmed', ...decided }), suggestion('b', { field: 'location', value: 'Nitra', status: 'dismissed', ...decided })) });
    await openPhoto(page);
    await suggest(page);
    const sent = form(page).getByRole('list', { name: 'Your suggestions' }).getByRole('listitem');
    await expect(sent.filter({ hasText: '1951' })).toContainText('Used');
    await expect(sent.filter({ hasText: 'Nitra' })).toContainText('Not used');
    await expect(form(page).getByRole('button', { name: /^Take back/ })).toHaveCount(0);
  });

  test('can say that they are not sure, where that makes sense', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...RELATIVE });
    await openPhoto(page);
    await suggest(page);
    const unsure = form(page).getByRole('checkbox', { name: 'I’m not sure', exact: true });
    await form(page).getByRole('radio', { name: 'Description', exact: true }).check();
    await expect(unsure).toHaveCount(0);
    await form(page).getByRole('radio', { name: 'Who is on it', exact: true }).check();
    await expect(unsure).toBeVisible();
    await form(page).getByRole('radio', { name: 'Date', exact: true }).check();
    await form(page).getByRole('spinbutton', { name: 'It should be year' }).fill('1951');
    await unsure.check();
    await form(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(form(page).getByRole('status')).toContainText('Sent.');
    expect(list(records)).toEqual([expect.objectContaining({ field: 'date', value: '1951', unsure: true })]);
    await expect(form(page).getByRole('list', { name: 'Your suggestions' })).toContainText('1951 (?)');
    await form(page).getByRole('radio', { name: 'Place', exact: true }).check();
    await expect(unsure).not.toBeChecked();
  });

  test('names someone on the photo', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...RELATIVE });
    await openPhoto(page);
    await suggest(page);
    await form(page).getByRole('radio', { name: 'Who is on it', exact: true }).check();
    await form(page).getByRole('combobox').fill('Uncle');
    await form(page).getByRole('option', { name: /Uncle Novák/ }).click();
    await form(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => list(records)).toEqual([expect.objectContaining({ field: 'person', value: 'Uncle Novák', personId: 'uncle' })]);
  });

  test('keeps what was typed when there is no connection', async ({ page }) => {
    const { server, records } = await openCloudApp(page, { ...RELATIVE });
    await openPhoto(page);
    await suggest(page);
    await form(page).getByRole('radio', { name: 'Place', exact: true }).check();
    await form(page).getByRole('textbox', { name: 'It should be' }).fill('Nitra');
    server.online = false;
    await form(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(form(page).getByRole('alert')).toContainText('Not sent yet', { timeout: 20000 });
    await expect(form(page).getByRole('textbox', { name: 'It should be' })).toHaveValue('Nitra');
    server.online = true;
    await form(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(form(page).getByRole('status')).toContainText('Sent.', { timeout: 20000 });
    expect(list(records)).toHaveLength(1);
  });

  test('a running slideshow waits, and typing does not steer it', async ({ page }) => {
    await openCloudApp(page, { ...RELATIVE, data: archive({ photos: { one: photo('one', { description: 'Garden', dateOfPhoto: '1950' }), two: photo('two', { description: 'Lake', dateOfPhoto: '1951' }) } }) });
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    const show = page.getByRole('dialog', { name: 'Slideshow', exact: true });
    const position = await show.getByLabel('Photo position').textContent();
    await suggest(page);
    await expect(show.getByRole('button', { name: 'Play', exact: true, includeHidden: true })).toBeAttached();
    await form(page).getByRole('radio', { name: 'Place', exact: true }).check();
    await form(page).getByRole('textbox', { name: 'It should be' }).pressSequentially('a s k');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    await expect(form(page)).toHaveCount(0);
    await expect(show).toBeVisible();
    await expect(show.getByLabel('Photo position')).toHaveText(position);
  });

  test('corrects a document and a person', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...RELATIVE });
    await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
    await page.locator('.doc-tile').click();
    await suggest(page);
    await expect(form(page).getByRole('radio', { name: 'Who is on it' })).toHaveCount(0);
    await form(page).getByRole('radio', { name: 'Something else', exact: true }).check();
    await form(page).getByRole('textbox', { name: 'What should change' }).fill('Page 2 comes first');
    await form(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(form(page).getByRole('status')).toContainText('Sent.');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
    await page.getByRole('button', { name: 'Select Uncle Novák', exact: true }).click();
    await suggest(page);
    await form(page).getByRole('radio', { name: 'Birth', exact: true }).check();
    await form(page).getByRole('spinbutton', { name: 'It should be year' }).fill('1931');
    await form(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => list(records).map(({ kind, targetId, field, value }) => ({ kind, targetId, field, value }))).toEqual(expect.arrayContaining([
      { kind: 'document', targetId: 'letter', field: 'other', value: 'Page 2 comes first' }, { kind: 'person', targetId: 'uncle', field: 'birthDate', value: '1931' }]));
  });
});

test.describe('an editor', () => {
  const review = page => page.getByRole('button', { name: /^Review/ }).first().click();
  const row = (page, text) => page.getByRole('list', { name: 'From the family' }).getByRole('listitem').filter({ hasText: text });

  test('is not asked to suggest, and confirms a date in the review', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s', { reason: 'Written on the back' })) });
    await review(page);
    await expect(row(page, '1951')).toContainText('Cousin Novák');
    await expect(row(page, '1951')).toContainText('1950');
    await expect(row(page, '1951')).toContainText('Written on the back');
    await expect(page.getByRole('button', { name: 'Suggest a correction' })).toHaveCount(0);
    await row(page, '1951').getByRole('button', { name: /^Confirm/ }).click();
    await expect.poll(() => records.suggestions.s).toMatchObject({ status: 'confirmed', decidedBy: addressOf('anna'), decidedAt: expect.any(Number) });
    expect(records.photos.one.dateOfPhoto).toBe('1951');
    await expect(row(page, '1951')).toHaveCount(0);
  });

  for (const [name, button, mark, old] of [['keeps the doubt of a relative, and is not asked about it at once', /^Confirm as unsure/, true], ['is not asked either when the old date was in doubt', /^Confirm as unsure/, true, true], ['knows better than an unsure relative', /^It’s certain/, false]]) test(name, async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: { ...suggested(suggestion('s', { unsure: true })), ...(old ? { photos: { one: photo('one', { description: 'Garden', dateOfPhoto: '1950', unconfirmed: { date: true } }) } } : {}) } });
    await review(page);
    await expect(row(page, '1951').getByRole('button')).toHaveCount(3);
    await expect(row(page, '1951').getByRole('note', { name: 'Unconfirmed' })).toBeVisible();
    await row(page, '1951').getByRole('button', { name: button }).click();
    await expect.poll(() => records.suggestions.s.status).toBe('confirmed');
    expect(records.photos.one.dateOfPhoto).toBe('1951');
    expect(records.photos.one.unconfirmed?.date ?? false).toBe(mark);
    await expect(page.getByRole('region', { name: 'Review', exact: true }).getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
  });

  test('dismisses one without changing the photo; the address stands for a person who is gone', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s', { byPersonId: 'gone' })) });
    await review(page);
    await expect(row(page, '1951')).toContainText(addressOf('eva'));
    await row(page, '1951').getByRole('button', { name: /^Dismiss/ }).click();
    await expect.poll(() => records.suggestions.s.status).toBe('dismissed');
    expect(records.photos.one.dateOfPhoto).toBe('1950');
  });

  test('sees photos with a suggestion first, also with other kinds of review switched off', async ({ page }) => {
    const photos = { a: photo('a', { description: 'Alone', dateOfPhoto: '1900', unconfirmed: { date: true } }), one: photo('one', { description: 'Garden', dateOfPhoto: '1950' }) };
    await page.addInitScript(() => localStorage.setItem('ftb-review-left-out-2', JSON.stringify(['ai:face'])));
    await openCloudApp(page, { ...EDITOR, data: archive({ photos, suggestions: { s: suggestion('s') } }) });
    await expect(page.getByRole('button', { name: /^Review.*\(2\)/ })).toBeVisible();
    await review(page);
    await expect(row(page, '1951')).toBeVisible();
  });

  test('confirms with what another device saved meanwhile', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s')) });
    Object.assign(records.photos.one, { description: 'Old garden', dateOfPhoto: '1949' });
    await review(page);
    await expect(row(page, '1951')).toContainText('1949');
    await row(page, '1951').getByRole('button', { name: /^Confirm/ }).click();
    await expect.poll(() => records.photos.one.dateOfPhoto).toBe('1951');
    expect(records.photos.one.description).toBe('Old garden');
  });

  test('does not repeat what another editor already decided', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s')) });
    Object.assign(records.suggestions.s, { status: 'dismissed', decidedBy: addressOf('jan'), decidedAt: 9 });
    await review(page);
    await row(page, '1951').getByRole('button', { name: /^Confirm/ }).click();
    await expect(row(page, '1951')).toHaveCount(0);
    expect(records.photos.one.dateOfPhoto).toBe('1950');
    expect(records.suggestions.s).toMatchObject({ status: 'dismissed', decidedBy: addressOf('jan') });
  });

  test('keeps it when the photo cannot be saved', async ({ page }) => {
    const { records, server } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s')) });
    await review(page);
    server.refuse = body => body.includes('/photos/');
    await row(page, '1951').getByRole('button', { name: /^Confirm/ }).click();
    await expect(row(page, '1951').getByRole('alert')).toBeVisible();
    expect(records.suggestions.s.status).toBe('waiting');
  });

  for (const kind of ['photo', 'document']) test(`does not count it as used when the ${kind} was deleted meanwhile`, async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s', kind === 'photo' ? {} : { kind, targetId: 'letter' })) });
    if (kind === 'photo') await review(page);
    else {
      await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
      await page.getByRole('button', { name: 'From the family (1)', exact: true }).click();
    }
    await expect(row(page, '1951')).toBeVisible();
    delete records[`${kind}s`][kind === 'photo' ? 'one' : 'letter'];
    await row(page, '1951').getByRole('button', { name: /^Confirm/ }).click();
    await expect(row(page, '1951').getByRole('alert')).toHaveText('It is no longer in the archive. The suggestion can only be dismissed.');
    expect(records.suggestions.s.status).toBe('waiting');
  });

  test('is told when they may not confirm any more', async ({ page }) => {
    const { records, server } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s')) });
    await review(page);
    server.denied = true;
    await row(page, '1951').getByRole('button', { name: /^Confirm/ }).click();
    await expect(row(page, '1951').getByRole('alert')).toHaveText('You no longer have permission to change this. Reload the page.');
    expect(records.suggestions.s.status).toBe('waiting');
  });

  test('gets only those that wait, not all there ever were', async ({ page }) => {
    const { server } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s'), suggestion('old', { status: 'dismissed', decidedBy: addressOf('jan'), decidedAt: 2 })) });
    await expect(page.getByRole('button', { name: /^Review/ }).first()).toBeVisible();
    const asked = server.sent.filter(body => body.includes('"suggestions"'));
    expect(asked.length).toBeGreaterThan(0);
    for (const body of asked) expect(body).toContain('"stringValue":"waiting"');
  });

  test('can only dismiss one for a deleted photo', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: suggested(suggestion('s', { targetId: 'gone' })) });
    await page.getByRole('button', { name: 'From the family (1)', exact: true }).click();
    await expect(row(page, '1951')).toContainText('No longer in the archive');
    await expect(row(page, '1951').getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
    await row(page, '1951').getByRole('button', { name: /^Dismiss/ }).click();
    await expect.poll(() => records.suggestions.s.status).toBe('dismissed');
  });

  test('confirms one for a document, from the page or while editing it', async ({ page }) => {
    const { records } = await openCloudApp(page, { ...EDITOR, data: suggested(
      suggestion('s', { kind: 'document', targetId: 'letter', field: 'location', value: 'Nitra' }), suggestion('m', { kind: 'document', targetId: 'letter', field: 'other', value: 'Page 2 comes first' })) });
    await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
    await page.getByRole('button', { name: 'From the family (2)', exact: true }).click();
    await expect(row(page, 'Nitra')).toContainText('Letter');
    await row(page, 'Nitra').getByRole('button', { name: /^Confirm/ }).click();
    await expect.poll(() => records.suggestions.s.status).toBe('confirmed');
    expect(records.documents.letter.location).toBe('Nitra');
    await page.keyboard.press('Escape');
    await page.locator('.doc-tile').click();
    await row(page, 'Page 2 comes first').getByRole('button', { name: /^Done/ }).click();
    await expect.poll(() => records.suggestions.m.status).toBe('confirmed');
  });

  test('confirms a person on a photo that has people already', async ({ page }) => {
    const data = archive({ photos: { one: photo('one', { description: 'Garden', people: ['Father Novák'], personIds: ['father'] }) }, suggestions: { s: suggestion('s', { field: 'person', value: 'Uncle Novák', personId: 'uncle' }) } });
    const { records } = await openCloudApp(page, { ...EDITOR, data });
    await review(page);
    await row(page, 'Uncle Novák').getByRole('button', { name: /^Confirm/ }).click();
    await expect.poll(() => records.suggestions.s.status).toBe('confirmed');
    expect(records.photos.one).toMatchObject({ people: ['Father Novák', 'Uncle Novák'], personIds: ['father', 'uncle'] });
  });

  test('confirms the first person on a photo that was uploaded without people', async ({ page }) => {
    const data = archive({ photos: { one: photo('one', { description: 'Garden', people: [] }) }, suggestions: { s: suggestion('s', { field: 'person', value: 'Uncle Novák', personId: 'uncle' }) } });
    const { records } = await openCloudApp(page, { ...EDITOR, data });
    await review(page);
    await row(page, 'Uncle Novák').getByRole('button', { name: /^Confirm/ }).click();
    await expect.poll(() => records.suggestions.s.status).toBe('confirmed');
    expect(records.photos.one).toMatchObject({ people: ['Uncle Novák'], personIds: ['uncle'] });
  });

  test('confirms one for a person: the photos follow the new name', async ({ page }) => {
    const data = archive({ photos: { one: photo('one', { description: 'Garden', people: ['Uncle Novák'], personIds: ['uncle'] }) }, suggestions: { s: suggestion('s', { kind: 'person', targetId: 'uncle', field: 'name', value: 'Karol Novák' }) } });
    const { records } = await openCloudApp(page, { ...EDITOR, data });
    await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'From the family (1)', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Select Uncle Novák', exact: true }).click();
    await page.locator('#family-tree-details').getByRole('listitem').filter({ hasText: 'Karol Novák' }).getByRole('button', { name: /^Confirm/ }).click();
    await expect.poll(() => records.suggestions.s.status).toBe('confirmed');
    expect(records.archive.familyTree.people.find(person => person.id === 'uncle')).toMatchObject({ name: 'Karol Novák', firstName: 'Karol' });
    expect(records.photos.one.people).toEqual(['Karol Novák']);
  });

  test('is told why a value does not fit', async ({ page }) => {
    const tree = structuredClone(TREE);
    tree.people.find(person => person.id === 'uncle').deathDate = '1920';
    const { records } = await openCloudApp(page, { ...EDITOR, data: archive({ archive: { familyTree: tree }, suggestions: { s: suggestion('s', { kind: 'person', targetId: 'uncle', field: 'birthDate', value: '1931' }) } }) });
    await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
    await page.getByRole('button', { name: 'From the family (1)', exact: true }).click();
    await row(page, '1931').getByRole('button', { name: /^Confirm/ }).click();
    await expect(row(page, '1931').getByRole('alert')).toBeVisible();
    expect(records.suggestions.s.status).toBe('waiting');
  });
});
