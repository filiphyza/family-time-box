import { test, expect } from '@playwright/test';
import { archive, letter, openCloudApp } from './cloud-app.mjs';

// Moving a page to another document. A mistake here could cost a scan, so the tests look at the pictures that are stored.
const KINDS = ['browser', 'folder', 'cloud'];
const link = path => `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(path)}?alt=media&token=token`;
const DOCUMENTS = {
  diary: { name: 'Zošit', date: '1950', pages: ['one', 'two', 'three'], restored: ['two'] },
  letters: { name: 'Listy z Vzorova', date: '1960', location: 'Vzorov', senders: [{ name: 'Eva Vzorová' }], pages: ['far'] },
  card: { name: 'Pohľadnica', date: '1970', pages: ['sea'] },
};

/** Opens the editor of the diary in an archive of this kind and puts what the tests need on the page. */
const open = async (page, kind, { documents = DOCUMENTS, language = 'en', role = 'owner', edit = true } = {}) => {
  let server, records;
  const details = ({ pages: _pages, restored: _restored, ...rest }) => ({ uploadDate: 1, senders: [], recipients: [], location: '', description: '', notes: '', ...rest });
  if (kind === 'cloud') {
    const stored = Object.fromEntries(Object.entries(documents).map(([id, document]) => [id, letter(id, { ...details(document), pages: document.pages.map(name => {
      const at = field => link(`documents/${id}/${name}_${field}_x`);
      return { id: name, fileName: `${name}.png`, aspect: 0.714, originalUrl: at('original'), thumbnailUrl: at('thumbnail'), ...(document.restored?.includes(name) ? { restoredUrl: at('restored') } : {}) };
    }) })]));
    ({ server, records } = await openCloudApp(page, { data: archive({ documents: stored }), language, role }));
  } else await page.goto('/');
  const pictures = await page.evaluate(async ({ kind, documents, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    if (kind === 'folder') {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('move-archive', { create: true });
      window.showDirectoryPicker = async () => folder;
      storageService.saveSettings({ language, storageType: 'filesystem' });
      if (!await storageService.connectFileSystem()) throw new Error('Test archive unavailable');
    } else if (kind === 'browser') storageService.saveSettings({ language, storageType: 'local' });
    const picture = text => {
      const canvas = document.createElement('canvas'); canvas.width = 150; canvas.height = 210;
      const context = canvas.getContext('2d'); context.fillStyle = '#eee'; context.fillRect(0, 0, 150, 210); context.fillStyle = '#a02020'; context.fillText(text, 5, 30);
      return canvas.toDataURL();
    };
    const pictures = {};
    const backend = kind === 'cloud' ? null : storageService.documentStore(storageService.adapter).backend;
    const records = [];
    for (const [id, { pages, restored = [], ...rest }] of Object.entries(documents)) {
      const stored = [];
      for (const name of pages) {
        const page = { id: name, fileName: `${name}.png`, aspect: 0.714 };
        for (const field of ['original', 'thumbnail', ...(restored.includes(name) ? ['restored'] : [])]) {
          const url = pictures[`documents/${id}/${name}_${field}_x`] = picture(`${name} ${field}`);
          if (backend) page[`${field}Url`] = await backend.putImage(id, `${name}_${field}_${crypto.randomUUID()}`, await (await fetch(url)).blob());
        }
        stored.push(page);
      }
      records.push({ id, uploadDate: 1, senders: [], recipients: [], location: '', description: '', notes: '', ...rest, pages: stored });
    }
    if (backend) for (const record of records) await backend.createRecord(record);
    return pictures;
  }, { kind, documents, language });
  for (const [name, url] of Object.entries(server ? pictures : {})) { server.files.add(name); server.contents.set(name, { type: 'image/png', body: Buffer.from(url.split(',')[1], 'base64') }); }
  await show(page, { edit });
  return { server, records, pictures };
};
const show = async (page, { edit = true, id = 'diary' } = {}) => {
  await page.goto(`/?document=${id}${edit ? '&edit' : ''}`);
  await expect(page.getByRole('dialog').first()).toBeVisible();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    window.backend = () => storageService.documentStore(storageService.adapter).backend;
    /** The next step of this kind fails: before it does anything, or after it is done, as when only the answer is lost. `skip`: how many go on first. */
    window.failOnce = (step, when, skip = 0) => {
      const target = backend(), original = target[step];
      target[step] = async (...args) => {
        if (skip-- > 0) return original.apply(target, args);
        target[step] = original;
        if (when === 'after') await original.apply(target, args);
        throw Object.assign(new Error('Test failure'), { code: 'unavailable' });
      };
    };
    /** From the change with this number on, no change or reading of a record gets an answer. `done`: that one goes through all the same; 'lost': it is decided and sent, but does not arrive. */
    window.cutFrom = (number, done) => {
      const target = backend(), original = target.changeRecord;
      let calls = 0;
      window.repair = () => { target.changeRecord = original; };
      target.changeRecord = async (...args) => {
        const call = calls++;
        const failure = Object.assign(new Error('Test failure'), { code: 'unavailable' });
        if (call === number && done === 'lost') return original.call(target, args[0], (...records) => { args[1](...records); throw failure; }, args[2]);
        if (call < number || call === number && done) { const result = await original.apply(target, args); if (call < number) return result; }
        throw failure;
      };
    };
    window.deleteElsewhere = id => { const target = backend(); return target.deleteRecord ? target.deleteRecord(id) : target.changeRecord(id, () => null); };
    /** Changes a stored document as another device would: this page does not notice. */
    window.elsewhere = (id, change) => backend().changeRecord(id, new Function('record', `return (${change})(record)`));
  });
};

/** What is stored: the pages of each document in order, with the text of the picture that each address leads to, or null. */
const look = async (page, { records, pictures }) => {
  const stored = await page.evaluate(async cloud => {
    const all = cloud ?? await backend().loadRecords(), found = {};
    for (const { id, pages } of all) found[id] = await Promise.all(pages.map(async page => ({ id: page.id, ...Object.fromEntries(await Promise.all(['original', 'thumbnail', 'restored'].filter(field => page[`${field}Url`]).map(async field => {
      const blob = await backend().readImage(page[`${field}Url`]).catch(() => null);
      return [field, blob && await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob); })];
    }))) })));
    return found;
  }, records ? Object.values(records.documents) : null);
  const names = new Map(Object.entries(pictures).map(([name, url]) => [url, name.split('/')[2].replace(/_x$/, '')]));
  return Object.fromEntries(Object.entries(stored).map(([id, pages]) => [id, pages.map(({ id, ...images }) => ({ id, ...Object.fromEntries(Object.entries(images).map(([field, url]) => [field, url && (names.get(url) ?? 'another')])) }))]));
};
const whole = (id, restored = false) => ({ id, original: `${id}_original`, thumbnail: `${id}_thumbnail`, ...(restored ? { restored: `${id}_restored` } : {}) });
const START = { diary: [whole('one'), whole('two', true), whole('three')], letters: [whole('far')], card: [whole('sea')] };
const MOVED = { diary: [whole('one'), whole('three')], letters: [whole('far'), whole('two', true)], card: [whole('sea')] };
const countOf = documents => Object.values(documents).flat().reduce((total, { id: _id, ...images }) => total + Object.keys(images).length, 0);
/** How many pictures the archive keeps, also those nothing points to. */
const kept = async (page, kind, { server }) => kind === 'cloud' ? [...server.files].filter(name => name.startsWith('documents/')).length
  : page.evaluate(() => backend().run('images', 'readonly', store => store.count()));

const editor = page => page.getByRole('dialog', { name: 'Document details', exact: true });
const pages = page => editor(page).getByRole('list', { name: 'Pages' }).getByRole('listitem');
const action = (page, number) => editor(page).getByRole('button', { name: `Move to another document…: ${number}`, exact: true });
const dialog = page => page.getByRole('dialog', { name: /^Move page \d+ to another document$/ });
const choice = (page, name) => dialog(page).getByRole('radio', { name: new RegExp(name) });
const submit = page => dialog(page).getByRole('button', { name: 'Move page', exact: true });
const choose = async (page, number = 2, name = 'Listy z Vzorova') => { await action(page, number).click(); await choice(page, name).check(); };
const removal = (page, number) => editor(page).getByRole('button', { name: `Remove page: ${number}`, exact: true });
const deletion = page => editor(page).getByRole('button', { name: 'Delete document', exact: true });
/** Leaves the document and opens another one, without loading anything again. */
const go = async (page, name) => { await page.keyboard.press('Escape'); await expect(editor(page)).toHaveCount(0); await page.getByRole('link', { name: new RegExp(name) }).click(); await expect(editor(page)).toBeVisible(); };
/** Page 2 of the diary is in the letters as well: the move stopped halfway and can be tried again. Returns a second tab that shows both. */
const twice = async page => {
  await choose(page);
  await page.evaluate(() => failOnce('changeRecord', 'before', 2));
  await submit(page).click();
  await expect(dialog(page).getByRole('alert')).toBeVisible();
  const other = await page.context().newPage();
  await show(other, { id: 'letters' });
  await expect(pages(other)).toHaveCount(2);
  return other;
};
const done = page => editor(page).getByRole('status').filter({ hasText: 'last page of “Listy z Vzorova”' });

for (const kind of KINDS) {
  test(`a page goes to the end of the other document with all its pictures (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    expect(await look(page, archive)).toEqual(START);
    await choose(page);
    await submit(page).click();
    await expect(done(page)).toBeFocused();
    await expect(dialog(page)).toHaveCount(0);
    await expect(pages(page)).toHaveCount(2);
    expect(await look(page, archive)).toEqual(MOVED);
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf(MOVED)); // the old files are gone, and nothing is left over
    // The page is shown there at once, and the first document can go without taking the pictures along.
    page.on('dialog', dialog => dialog.accept());
    await editor(page).getByRole('button', { name: 'Delete document', exact: true }).click();
    await expect(editor(page)).toHaveCount(0);
    await page.getByRole('link', { name: /Listy z Vzorova/ }).click();
    await expect(pages(page)).toHaveCount(2);
    await show(page, { id: 'letters' });
    await expect(pages(page)).toHaveCount(2);
    const { diary: _gone, ...others } = MOVED;
    expect(await look(page, archive)).toEqual(others);
  });

  // Steps: reading, adding and removing are changes 0, 1 and 2 of a record.
  for (const [name, step, when, skip, twice] of [
    ['while the pictures are copied', 'putImage', 'before', 1, false], ['before the page is added', 'changeRecord', 'before', 1, false], ['when the answer to adding is lost', 'changeRecord', 'after', 1, true],
    ['between adding and removing', 'changeRecord', 'before', 2, true],
  ]) test(`a break ${name} loses nothing, and trying again gives the page once (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page);
    await page.evaluate(args => failOnce(...args), [step, when, skip]);
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText(twice ? 'in both documents now' : 'Nothing was changed');
    expect(await look(page, archive)).toEqual(twice ? { ...START, letters: MOVED.letters } : START);
    await submit(page).click();
    await expect(done(page)).toBeVisible();
    expect(await look(page, archive)).toEqual(MOVED);
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf(MOVED));
  });

  test(`when only the answer to removing is lost, the page is moved (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page);
    await page.evaluate(() => failOnce('changeRecord', 'after', 2));
    await submit(page).click();
    await expect(done(page)).toBeFocused();
    await expect(pages(page)).toHaveCount(2); // as it is stored, so nobody removes the page there as one too many
    expect(await look(page, archive)).toEqual(MOVED);
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf(MOVED));
  });

  test(`a page that is shown twice but stored once is not removed (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    page.on('dialog', dialog => dialog.accept());
    await choose(page);
    await page.evaluate(() => cutFrom(2, true)); // the page is removed here, and nobody hears of it
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText('may be in the other document only');
    expect(await look(page, archive)).toEqual(MOVED);
    await page.keyboard.press('Escape');
    await expect(pages(page)).toHaveCount(3);
    await go(page, 'Listy z Vzorova');
    await expect(pages(page)).toHaveCount(2);
    await removal(page, 2).click();
    await expect(editor(page).getByRole('alert')).toContainText('could not be checked');
    await page.evaluate(() => repair());
    await removal(page, 2).click();
    await expect(editor(page).getByRole('alert')).toContainText('in one document only');
    await expect(pages(page)).toHaveCount(2);
    expect(await look(page, archive)).toEqual(MOVED);
    // Now the diary is shown as it is stored, and removing the page is what it seems.
    await go(page, 'Zošit');
    await expect(pages(page)).toHaveCount(2);
    await go(page, 'Listy z Vzorova');
    await removal(page, 2).click();
    await expect(pages(page)).toHaveCount(1);
    await expect.poll(() => look(page, archive)).toEqual({ ...MOVED, letters: START.letters });
  });

  test(`an outdated tab does not remove the last copy (${kind})`, async ({ page }) => {
    const archive = await open(page, kind), stale = await twice(page);
    stale.on('dialog', dialog => dialog.accept());
    await submit(page).click();
    await expect(done(page)).toBeVisible();
    await expect(pages(stale)).toHaveCount(2);
    await removal(stale, 2).click();
    await expect(editor(stale).getByRole('alert')).toContainText('in one document only');
    expect(await look(page, archive)).toEqual(MOVED);
    await go(stale, 'Zošit');
    await expect(pages(stale)).toHaveCount(2);
  });

  test(`a page that is stored in both documents is removed from one (${kind})`, async ({ page }) => {
    const archive = await open(page, kind), other = await twice(page);
    other.on('dialog', dialog => dialog.accept());
    await removal(other, 2).click();
    await expect(pages(other)).toHaveCount(1);
    await expect.poll(() => look(page, archive)).toEqual(START);
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf(START));
  });

  test(`a document with the last copy of a page that is shown elsewhere is not deleted (${kind})`, async ({ page }) => {
    const archive = await open(page, kind), stale = await twice(page);
    stale.on('dialog', dialog => dialog.accept());
    await submit(page).click();
    await expect(done(page)).toBeVisible();
    await deletion(stale).click();
    await expect(editor(stale).getByRole('alert')).toContainText('in one document only');
    expect(await look(page, archive)).toEqual(MOVED);
    // The screen is right now, so the second time it is what the user wants.
    await deletion(stale).click();
    await expect(editor(stale)).toHaveCount(0);
    expect(await look(page, archive)).toEqual({ diary: MOVED.diary, card: MOVED.card });
  });

  test(`a tab from before the move does not delete the last copy with the other document (${kind})`, async ({ page }) => {
    const archive = await open(page, kind), stale = await page.context().newPage();
    await show(stale, { id: 'letters' });
    stale.on('dialog', dialog => dialog.accept());
    await choose(page);
    await submit(page).click();
    await expect(done(page)).toBeVisible();
    await expect(pages(stale)).toHaveCount(1); // it knows nothing of the page here, and still shows it in the diary
    await deletion(stale).click();
    await expect(editor(stale).getByRole('alert')).toContainText('in one document only');
    await expect(pages(stale)).toHaveCount(2);
    expect(await look(page, archive)).toEqual(MOVED);
  });

  test(`a document is deleted when its page is stored in the other one too (${kind})`, async ({ page }) => {
    const archive = await open(page, kind), other = await twice(page);
    other.on('dialog', dialog => dialog.accept());
    await deletion(other).click();
    await expect(editor(other)).toHaveCount(0);
    expect(await look(page, archive)).toEqual({ diary: START.diary, card: START.card });
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf(START) - 2);
  });

  // In the cloud the document is marked first.
  const deleting = kind === 'cloud' ? 1 : 0;
  for (const done of [true, 'lost', false]) test(`a deletion without an answer says ${done ? `that the document may be gone (${done === true ? 'it is' : 'it is not'}, ${kind})` : `that it failed when nothing was sent (${kind})`}`, async ({ page }) => {
    const archive = await open(page, kind);
    if (kind === 'cloud') archive.records.documentNotes = { diary: { notes: 'Attic' }, letters: { notes: 'Cellar' } };
    page.on('dialog', dialog => dialog.accept());
    await page.evaluate(args => cutFrom(...args), [deleting, done]);
    for (let tries = 0; tries < 2; tries++) { // the second one does not even get to the deletion
      await deletion(page).click();
      await expect(editor(page).getByRole('alert')).toContainText(done ? 'may already be deleted' : 'could not be deleted');
      await expect(deletion(page)).toBeEnabled();
    }
    // Whatever happens to this page, no notes stay behind.
    if (kind === 'cloud') expect([Object.keys(archive.records.documents).includes('diary'), Object.keys(archive.records.documentNotes)]).toEqual(done === true ? [false, ['letters']] : [true, ['diary', 'letters']]);
    await page.evaluate(() => repair());
    await deletion(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await look(page, archive)).toEqual({ letters: START.letters, card: START.card });
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf({ letters: START.letters, card: START.card }));
    if (kind === 'cloud') expect(archive.records.documentNotes).toEqual({ letters: { notes: 'Cellar' } });
  });

  test(`a deletion that failed once is looked up (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    page.on('dialog', dialog => dialog.accept());
    await page.evaluate(skip => failOnce('changeRecord', 'before', skip), deleting);
    await deletion(page).click();
    await expect(editor(page).getByRole('alert')).toContainText('could not be deleted');
    expect(await look(page, archive)).toEqual(START);
    await page.evaluate(skip => failOnce('changeRecord', 'after', skip), deleting);
    await deletion(page).click(); // only the answer is lost
    await expect(editor(page)).toHaveCount(0);
    expect(await look(page, archive)).toEqual({ letters: START.letters, card: START.card });
  });

  test(`copies that the page there still uses are not deleted (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page, 1);
    // The page is added, but the answer is lost. It is enhanced there before the save is tried again by itself.
    await page.evaluate(() => {
      const target = backend(), change = target.changeRecord;
      let calls = 0;
      target.changeRecord = async (...args) => {
        const call = calls++, result = await change.apply(target, args);
        if (call !== 1) return result;
        target.changeRecord = change;
        const enhanced = await target.putImage('letters', `restored_${crypto.randomUUID()}`, await target.readImage(result.after.pages[1].originalUrl));
        await change.call(target, 'letters', record => ({ ...record, pages: record.pages.map(page => page.id === 'one' ? { ...page, restoredUrl: enhanced } : page) }));
        return change.apply(target, args);
      };
    });
    await submit(page).click();
    await expect(done(page)).toBeVisible();
    expect(await look(page, archive)).toEqual({ ...START, diary: START.diary.slice(1), letters: [whole('far'), { ...whole('one'), restored: 'one_original' }] });
  });

  test(`a page with a picture that cannot be read stays, and that is said (${kind})`, async ({ page }) => {
    await open(page, kind);
    await choose(page);
    await page.evaluate(() => { backend().readImage = async () => { throw new Error('Test failure'); }; });
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText('Nothing was changed');
    await expect(dialog(page).getByRole('alert')).not.toContainText('both');
  });

  test(`after a reload the page is recognised in the other document (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page);
    await page.evaluate(() => failOnce('changeRecord', 'before', 2));
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toBeVisible();
    await show(page);
    await expect(pages(page)).toHaveCount(3);
    await choose(page);
    await submit(page).click();
    await expect(done(page)).toBeVisible();
    expect(await look(page, archive)).toEqual(MOVED);
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf(MOVED));
  });

  test(`a page that differs in the other document is not removed here (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page);
    await page.evaluate(() => failOnce('changeRecord', 'before', 2));
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toBeVisible();
    // Meanwhile the page there loses its enhanced version.
    await page.evaluate(() => elsewhere('letters', `record => ({ ...record, pages: record.pages.map(({ restoredUrl, ...page }) => page) })`));
    const before = await look(page, archive);
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText('pictures there are different');
    expect(await look(page, archive)).toEqual(before);
    expect(before.diary).toEqual(START.diary);
  });

  test(`what others changed meanwhile stays (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page);
    await page.evaluate(async () => {
      await elsewhere('letters', `record => ({ ...record, description: 'From elsewhere', pages: [{ ...record.pages[0], id: 'added' }, ...record.pages] })`);
      await elsewhere('diary', `record => ({ ...record, location: 'Elsewhere', pages: [...record.pages].reverse() })`);
    });
    await submit(page).click();
    await expect(done(page)).toBeVisible();
    const stored = await look(page, archive);
    expect(stored.letters.map(({ id }) => id)).toEqual(['added', 'far', 'two']);
    expect(stored.diary.map(({ id }) => id)).toEqual(['three', 'one']);
    const [diary, letters] = await page.evaluate(async cloud => { const all = cloud ?? await backend().loadRecords(); return ['diary', 'letters'].map(id => all.find(item => item.id === id)); }, archive.records ? Object.values(archive.records.documents) : null);
    expect([diary.location, letters.description]).toEqual(['Elsewhere', 'From elsewhere']);
  });

  test(`a document or page that is gone, and the only page left, are said and change nothing (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page);
    // Deleted by somebody else in the moment before the page is added.
    await page.evaluate(() => { const target = backend(), put = target.putImage; target.putImage = async (...args) => { target.putImage = put; await deleteElsewhere('letters'); return put.apply(target, args); }; });
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText('“Listy z Vzorova” is no longer in the archive');
    const { letters: _gone, ...left } = START;
    expect(await look(page, archive)).toEqual(left);
    if (kind !== 'folder') await expect.poll(() => kept(page, kind, archive)).toBe(countOf(left) + 2); // of the deleted document, whose own files this test leaves
    // Deleted between adding and removing: the page stays here.
    await choice(page, 'Pohľadnica').check();
    await page.evaluate(() => { const target = backend(), change = target.changeRecord; let calls = 0; target.changeRecord = async (...args) => { if (calls++ === 2) { target.changeRecord = change; await deleteElsewhere('card'); } return change.apply(target, args); }; });
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText('“Pohľadnica” is no longer in the archive');
    expect(await look(page, archive)).toEqual({ diary: START.diary });
  });

  test(`a page that somebody removed, or left as the only one, is not moved (${kind})`, async ({ page }) => {
    const archive = await open(page, kind);
    await choose(page);
    await page.evaluate(() => elsewhere('diary', `record => ({ ...record, pages: record.pages.filter(({ id }) => id === 'two') })`));
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText('at least one page');
    await page.evaluate(() => elsewhere('diary', `record => ({ ...record, pages: record.pages.map(page => ({ ...page, id: 'four' })) })`));
    await submit(page).click();
    await expect(dialog(page).getByRole('alert')).toContainText('no longer in this document');
    expect((await look(page, archive)).letters).toEqual(START.letters);
  });
}

for (const complete of [true, false]) test(`two tabs that move the same page at the same time give it once (the other one ${complete ? 'is done' : 'stops halfway'})`, async ({ page }) => {
  const archive = await open(page, 'browser');
  const other = await page.context().newPage();
  await show(other);
  await choose(page); await choose(other);
  // The other tab adds the page while this one is about to.
  await page.evaluate(() => { const target = backend(), change = target.changeRecord; let calls = 0; target.changeRecord = async (...args) => {
    if (calls++ === 1) { target.changeRecord = change; await new Promise(resolve => { window.goOn = resolve; }); }
    return change.apply(target, args);
  }; });
  if (!complete) await other.evaluate(() => failOnce('changeRecord', 'before', 2));
  await submit(page).click();
  await page.waitForFunction(() => window.goOn);
  await expect(submit(page)).toBeDisabled();
  await submit(other).click();
  await expect(complete ? done(other) : dialog(other).getByRole('alert')).toBeVisible();
  await page.evaluate(() => goOn());
  await expect(dialog(page)).toHaveCount(0);
  expect(await look(page, archive)).toEqual(MOVED);
  await expect.poll(() => kept(page, 'browser', archive)).toBe(countOf(MOVED));
});

test('pictures that cannot be read in the other document leave the page here', async ({ page }) => {
  const archive = await open(page, 'browser');
  await choose(page);
  await page.evaluate(() => { const target = backend(), put = target.putImage; target.putImage = async (id, name) => { target.putImage = put; return put.call(target, id, name, new Blob(['x'], { type: 'image/png' })); }; });
  await submit(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Nothing was changed');
  expect(await look(page, archive)).toEqual(START);
  expect(await kept(page, 'browser', archive)).toBe(countOf(START));
});

test('a new link of the same picture is not another picture (cloud)', async ({ page }) => {
  const archive = await open(page, 'cloud');
  await choose(page);
  // All links are renewed between adding and removing (functions/src/images.ts).
  await page.evaluate(() => { const target = backend(), change = target.changeRecord; let calls = 0; target.changeRecord = async (...args) => {
    if (calls++ === 2) { target.changeRecord = change; await elsewhere('diary', `record => JSON.parse(JSON.stringify(record).replaceAll('token=token', 'token=renewed'))`); }
    return change.apply(target, args);
  }; });
  await submit(page).click();
  await expect(done(page)).toBeVisible();
  expect(await look(page, archive)).toEqual(MOVED);
});

test('the history has a change of both documents, by the one who made it', async ({ page }) => {
  const archive = await open(page, 'cloud');
  const before = structuredClone(archive.records.documents);
  archive.server.written.length = 0;
  await choose(page);
  await submit(page).click();
  await expect(done(page)).toBeVisible();
  expect(archive.server.written.map(({ path }) => path)).toEqual(['documents/letters', 'documents/diary']);
  const entries = await page.evaluate(async ({ before, after }) => {
    const { historyEntries } = await import('/utils/history.ts');
    return ['letters', 'diary'].map(id => historyEntries(`documents/${id}`, before[id], after[id]).map(({ action, by, changes }) => ({ action, by, changes: changes.map(({ field, before, after }) => [field, before.length, after.length]) })));
  }, { before, after: archive.records.documents });
  const by = 'anna@example.invalid';
  expect(entries).toEqual([[{ action: 'changed', by, changes: [['pages', 1, 2]] }], [{ action: 'changed', by, changes: [['pages', 3, 2]] }]]);
});

test('the first page is moved: the next one is the cover and is shown', async ({ page }) => {
  await open(page, 'browser');
  await choose(page, 1);
  await submit(page).click();
  await expect(done(page)).toBeVisible();
  await expect(editor(page).getByRole('button', { name: 'Go to page 1', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(editor(page).getByRole('button', { name: 'Go to page 1', exact: true })).toHaveAttribute('title', 'two.png');
});

test('edits of the document that are not saved stop the move and stay', async ({ page }) => {
  const archive = await open(page, 'browser');
  await page.evaluate(() => { const target = backend(), edit = target.editRecord; target.editRecord = async () => { throw new Error('Test failure'); }; window.repair = () => { target.editRecord = edit; }; });
  const description = editor(page).getByRole('textbox', { name: 'Description', exact: true });
  await description.fill('Not saved'); await description.blur();
  await expect(editor(page).getByRole('alert')).toBeVisible();
  await choose(page);
  await submit(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('not saved yet');
  expect(await look(page, archive)).toEqual(START);
  await page.keyboard.press('Escape');
  await expect(description).toHaveValue('Not saved');
  // Once they are saved, the page can go; an edit typed just before goes along.
  await page.evaluate(() => repair());
  await description.fill('Saved now');
  await choose(page);
  await submit(page).click();
  await expect(done(page)).toBeVisible();
  await expect(description).toHaveValue('Saved now');
  expect(await page.evaluate(async () => (await backend().loadRecords()).find(({ id }) => id === 'diary').description)).toBe('Saved now');
  expect(await look(page, archive)).toEqual(MOVED);
});

test('the only page, and one that is being enhanced, cannot be moved', async ({ page }) => {
  await open(page, 'browser');
  await page.evaluate(async () => {
    const { runAiRequest, aiTarget } = await import('/services/aiRequests.ts');
    void runAiRequest({ target: aiTarget('restore', 'diary', 'two'), name: 'x', order: () => new Promise(() => {}), deliver: async () => {}, keep: () => ({}), explain: () => '' });
  });
  await expect(action(page, 2)).toBeDisabled();
  await expect(action(page, 1)).toBeEnabled();
  await show(page, { id: 'letters' });
  await expect(action(page, 1)).toBeDisabled();
});

test('without another document there is nothing to move to', async ({ page }) => {
  await open(page, 'browser', { documents: { diary: DOCUMENTS.diary } });
  await expect(pages(page)).toHaveCount(3);
  await expect(action(page, 1)).toHaveCount(0);
});

for (const role of ['editor', 'relative']) test(`the action is not shown to ${role === 'editor' ? 'an editor' : 'a relative'}`, async ({ page }) => {
  await open(page, 'cloud', { role });
  await expect(page.getByRole('dialog', { name: role === 'editor' ? 'Document details' : 'Document viewer', exact: true })).toBeVisible();
  if (role === 'editor') await expect(pages(page)).toHaveCount(3);
  await expect(page.getByRole('button', { name: /Move to another document/ })).toHaveCount(0);
});

test('the documents are searched and chosen with the keyboard', async ({ page }) => {
  const archive = await open(page, 'browser');
  await action(page, 2).focus();
  await page.keyboard.press('Enter');
  const search = dialog(page).getByRole('searchbox');
  await expect(search).toBeFocused();
  await expect(dialog(page).getByRole('radio')).toHaveCount(2); // not the one the page is in
  await expect(submit(page)).toBeDisabled();
  await page.keyboard.type('nobody');
  await expect(dialog(page).getByRole('status')).toHaveText('No documents found.');
  await search.fill('vzorova eva');
  await expect(dialog(page).getByRole('radio')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(choice(page, 'Listy z Vzorova')).toBeChecked();
  // A choice that the search hides does not count.
  await search.fill('pohladnica');
  await expect(submit(page)).toBeDisabled();
  await search.fill('');
  await expect(submit(page)).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(editor(page)).toBeVisible();
  await expect(action(page, 2)).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('searchbox').fill('listy');
  await page.keyboard.press('Tab'); await page.keyboard.press('Space'); await page.keyboard.press('Enter');
  await expect(done(page)).toBeFocused();
  expect(await look(page, archive)).toEqual(MOVED);
});

test('a deletion without an answer says so in Slovak', async ({ page }) => {
  await open(page, 'browser', { language: 'sk' });
  page.on('dialog', dialog => dialog.accept());
  await page.evaluate(() => cutFrom(0, true));
  await page.getByRole('button', { name: 'Odstrániť dokument', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('už môže byť odstránený');
});

test('it works in Slovak on a phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'browser', { language: 'sk' });
  const button = page.getByRole('button', { name: 'Presunúť do iného dokumentu…: 2', exact: true });
  await button.scrollIntoViewIfNeeded();
  expect((await button.boundingBox()).width).toBeGreaterThanOrEqual(24);
  await page.screenshot({ path: testInfo.outputPath('organizer-mobile.png') });
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Presunúť stranu 2 do iného dokumentu', exact: true });
  await dialog.getByRole('radio', { name: /Listy z Vzorova/ }).check();
  await page.screenshot({ path: testInfo.outputPath('move-page-mobile.png') });
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Presunúť stranu', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '„Listy z Vzorova“' })).toBeVisible();
});
