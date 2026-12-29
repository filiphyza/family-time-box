import { test, expect } from '@playwright/test';
import { serveFirestore } from './firestore-server.mjs';

// Two devices with a copy of the same family tree: each edits its own copy, not knowing what the other one saved.
const PROJECT = 'demo-tree';
const TREE = { rootId: 'a', people: [
  { id: 'a', name: 'Anna Stará', firstName: 'Anna', lastName: 'Stará' }, { id: 'b', name: 'Boris Starý', firstName: 'Boris', lastName: 'Starý', birthDate: '1940' },
  { id: 'c', name: 'Cyril Starý', firstName: 'Cyril', lastName: 'Starý' }, { id: 'd', name: 'Dana Nová', firstName: 'Dana', lastName: 'Nová' },
  { id: 'e', name: 'Emil Malý', firstName: 'Emil', lastName: 'Malý' },
], families: [{ id: 'f1', parentIds: ['a', 'b'], childIds: ['c'] }] };
const SUGGESTIONS = [
  { id: 's1', kind: 'details', personId: 'b', details: { deathDate: '1999' }, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 's2', kind: 'relative', relation: 'child', personId: 'a', name: 'Filip Starý', newPersonId: 'n2', createdAt: '2026-01-01T00:00:00.000Z' },
];
const PHOTO = { fileName: 'photo.png', uploadDate: 1, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false };
const DOCUMENT = { pages: [], uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '' };
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const start = async page => {
  await page.goto('/');
  await page.evaluate(() => {
    const service = async () => (await import('/services/storageService.ts')).storageService;
    const tools = () => import('/utils/familyTree.ts');
    window.device = {
      tree: null,
      async open(storageType, projectId) {
        const storage = await service();
        if (storageType === 'filesystem') {
          const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive', { create: true });
          window.showDirectoryPicker = async () => folder;
        }
        storage.saveSettings({ language: 'en', storageType, firebaseConfig: { apiKey: 'x', authDomain: 'x', projectId, storageBucket: 'x', messagingSenderId: 'x', appId: 'x' } });
        if (storageType === 'filesystem') await storage.connectFileSystem();
      },
      /** The whole archive as given. */
      async fill({ tree, suggestions = [], photos = [], documents = [] }) {
        const storage = await service();
        await storage.saveFamilyTree(tree);
        await storage.saveTreeSuggestions({ suggestions });
        for (const photo of photos) await storage.adapter.savePhoto(photo, true); // an edit could not put back other pictures
        for (const document of documents) await storage.saveDocument(document);
      },
      async load() { const storage = await service(); this.tree = await storage.loadFamilyTree(); await storage.loadPhotos(); await storage.loadDocuments(); },
      /** `edit`: what happens to the copy of this device. */
      async save(edit) {
        const next = edit(structuredClone(this.tree), await tools());
        this.tree = await (await service()).editFamilyTree((await import('/utils/treeChanges.ts')).treeEdit(this.tree, next));
      },
      add(name, relation, choice) { return this.save((tree, { addFamilyMember }) => addFamilyMember(tree, name, relation, choice)); },
      remove(id) { return this.save((tree, { removeFamilyMember }) => removeFamilyMember(tree, id)); },
      change(id, details) {
        return this.save((tree, { updateFamilyMember }) => {
          const { name, ...person } = tree.people.find(person => person.id === id);
          return updateFamilyMember(tree, id, { ...person, ...details });
        });
      },
      async suggestion(ids, confirm) { this.tree = (await (await service()).handleTreeSuggestions(ids, confirm)).tree; },
    };
  });
};
const act = (page, action, ...args) => page.evaluate(({ action, args }) => window.device[action](...args), { action, args });
/** 'saved', or why it was refused. */
const attempt = (page, action, ...args) => page.evaluate(({ action, args }) => window.device[action](...args).then(() => 'saved', error => error.code || error.message), { action, args });

const offline = context => context.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), route => route.abort());
const local = (storageType, read) => async ({ context }) => {
  await offline(context);
  const [one, two] = [await context.newPage(), await context.newPage()];
  for (const page of [one, two]) { await start(page); await act(page, 'open', storageType); }
  return { one, two, stored: () => one.evaluate(read), fill: ({ photos = [], documents = [], ...rest }) => act(one, 'fill', { ...rest, photos: photos.map(photo => ({ ...PHOTO, originalUrl: PIXEL, ...photo })), documents: documents.map(document => ({ ...DOCUMENT, ...document })) }) };
};
const devices = {
  browser: local('local', async () => {
    const all = async (name, ...keys) => {
      const db = await new Promise(resolve => { indexedDB.open(name).onsuccess = event => resolve(event.target.result); });
      const found = await Promise.all(keys.map(([store, key]) => new Promise(resolve => { const objects = db.transaction(store).objectStore(store); (key ? objects.get(key) : objects.getAll()).onsuccess = event => resolve(event.target.result); })));
      db.close();
      return found;
    };
    const [tree, suggestions] = await all('ancestry-lens-family-tree', ['tree', 'familyTree'], ['tree', 'treeSuggestions']);
    return { tree, suggestions: suggestions.suggestions, photos: await (await import('/services/storageService.ts')).storageService.loadPhotos(), documents: (await all('ancestry-lens-documents', ['documents']))[0] };
  }),
  folder: local('filesystem', async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
    const { readArchiveFile } = await import('/tests/archive-file.mjs');
    const read = async name => readArchiveFile(await folder.getFileHandle(name)).catch(() => []);
    return { tree: await read('ancestry_family_tree.json'), suggestions: (await read('ancestry_tree_suggestions.json')).suggestions, photos: await read('ancestry_db.json').catch(() => []), documents: await read('ancestry_documents.json').catch(() => []) };
  }),
  cloud: async ({ context, browser, baseURL }) => {
    const other = await browser.newContext({ baseURL });
    const data = {};
    const servers = [await serveFirestore(context, data, { writes: true }), await serveFirestore(other, data, { writes: true })];
    const [one, two] = [await context.newPage(), await other.newPage()];
    for (const page of [one, two]) { await start(page); await act(page, 'open', 'cloud', PROJECT); }
    const stored = async () => {
      const { archive, photos = {}, documents = {} } = structuredClone(data[PROJECT]);
      return { tree: archive.familyTree, suggestions: archive.treeSuggestions?.suggestions, photos: Object.values(photos), documents: Object.values(documents) };
    };
    const byId = list => Object.fromEntries(list.map(item => [item.id, item]));
    const fill = ({ tree, suggestions = [], photos = [], documents = [] }) => {
      data[PROJECT] = structuredClone({ archive: { familyTree: tree, treeSuggestions: { suggestions } }, documents: byId(documents.map(document => ({ ...DOCUMENT, ...document }))),
        photos: byId(photos.map(photo => ({ ...PHOTO, ...photo, originalUrl: 'https://images.invalid/x.png' }))) });
    };
    return { one, two, servers, data, stored, fill, close: () => other.close() };
  },
};

/** A tree in a few words: people with years, then who belongs to whom. */
const show = ({ people, families, rootId }) => {
  const name = id => people.find(person => person.id === id).name.split(' ')[0];
  return [people.map(person => name(person.id) + (person.id === rootId ? '*' : '') + (person.birthDate || person.deathDate ? ` ${person.birthDate || ''}-${person.deathDate || ''}` : '')).join(', '),
    ...families.map(({ parentIds, childIds }) => `${parentIds.map(name).join('+')}: ${childIds.map(name).join(' ')}`.trim())].join(' | ');
};

// What the first device does, then the second one with the copy it loaded before, and the tree that has to be stored.
const FIRST = {
  add: ['add', 'Gita Stará', { type: 'child', familyId: 'f1' }], edit: ['change', 'c', { birthDate: '1970' }], rename: ['change', 'c', { firstName: 'Cyprián' }],
  remove: ['remove', 'c'], link: ['add', 'Dana Nová', { type: 'spouse', personId: 'c' }, { personId: 'd' }], confirm: ['suggestion', ['s1'], true],
};
const SECOND = {
  add: ['add', 'Hugo Starý', { type: 'child', familyId: 'f1' }], edit: ['change', 'b', { birthDate: '1941' }], rename: ['change', 'b', { firstName: 'Bruno' }],
  remove: ['remove', 'e'], link: ['add', 'Emil Malý', { type: 'parent', personId: 'a' }, { personId: 'e' }], confirm: ['suggestion', ['s2'], true],
};

/** Loads until the device has what is stored: a client that is still reading an older state hands that out first. */
const load = async (page, stored) => {
  const { tree } = await stored();
  await expect.poll(async () => { await act(page, 'load'); return show(await page.evaluate(() => window.device.tree)); }).toBe(show(tree));
};
const summary = ({ tree, suggestions, photos, documents }) => ({
  tree: show(tree), suggestions: (suggestions || []).map(item => item.id),
  photos: photos.map(({ id, people, personIds }) => [id, people, personIds || []]).sort(([one], [two]) => one < two ? -1 : 1),
  documents: documents.map(({ senders, recipients }) => [senders, recipients]),
});
const PHOTOS = [{ id: 'pb', people: ['Boris Starý'] }, { id: 'pc', people: ['Cyril Starý'] }, { id: 'pd', people: ['Dana Nová'] }];
const DOCUMENTS = [{ id: 'dc', senders: [{ name: 'Cyril Starý' }], recipients: [{ name: 'Boris Starý' }] }];
const ARCHIVE = { tree: TREE, suggestions: SUGGESTIONS, photos: PHOTOS, documents: DOCUMENTS };

for (const [storage, setUp] of Object.entries(devices)) {
  test(`both devices keep what they did to the family tree: ${storage}`, async ({ context, browser, baseURL }) => {
    test.setTimeout(120_000);
    const { one, two, stored, fill, close } = await setUp({ context, browser, baseURL });
    const wrong = [];
    for (const [first, doFirst] of Object.entries(FIRST)) for (const [second, doSecond] of Object.entries(SECOND)) {
      const run = async inTurn => {
        await fill(ARCHIVE);
        await load(one, stored); await load(two, stored);
        await act(one, ...doFirst);
        if (inTurn) await load(two, stored);
        await act(two, ...doSecond);
        return summary(await stored());
      };
      // As if the second device had seen the first one's change: the one after the other is what has to come out.
      const expected = await run(true), found = await run(false);
      if (JSON.stringify(found) !== JSON.stringify(expected)) wrong.push({ first, second, found, expected });
      // What the second device goes on with is what is stored.
      const shown = await two.evaluate(() => window.device.tree);
      if (show(shown) !== found.tree) wrong.push({ first, second, shown: show(shown), stored: found.tree });
    }
    expect(wrong).toEqual([]);
    await close?.();
  });

  test(`changes of the family tree that do not fit together: ${storage}`, async ({ context, browser, baseURL }) => {
    test.setTimeout(120_000);
    const { one, two, stored, fill, close } = await setUp({ context, browser, baseURL });
    /** Both start from the same tree. Returns how the second edit went, and what is stored after it. */
    const both = async (doFirst, doSecond, archive = ARCHIVE) => {
      await fill(archive);
      await load(one, stored); await load(two, stored);
      expect(await attempt(one, ...doFirst)).toBe('saved');
      const before = summary(await stored());
      const result = await attempt(two, ...doSecond);
      const after = summary(await stored());
      if (result !== 'saved') expect(after).toEqual(before); // nothing at all was written
      return [result, after.tree];
    };
    const base = 'Anna*, Boris 1940-, Cyril, Dana, Emil | Anna+Boris: Cyril';
    // The same field: the later one wins. Others of the same person stay.
    expect(await both(['change', 'b', { birthDate: '1941' }], ['change', 'b', { birthDate: '1942' }])).toEqual(['saved', base.replace('1940', '1942')]);
    expect(await both(['change', 'b', { birthDate: '1941' }], ['change', 'b', { deathDate: '1999' }])).toEqual(['saved', base.replace('1940-', '1941-1999')]);
    // Someone who was removed is not brought back, and nobody is linked to them.
    expect(await both(['remove', 'c'], ['change', 'c', { birthDate: '1970' }])).toEqual(['goneElsewhere', 'Anna*, Boris 1940-, Dana, Emil | Anna+Boris:']);
    expect(await both(['remove', 'c'], ['add', 'Hugo Starý', { type: 'child', personId: 'c' }])).toEqual(['goneElsewhere', 'Anna*, Boris 1940-, Dana, Emil | Anna+Boris:']);
    expect(await both(['remove', 'c'], ['remove', 'c'])).toEqual(['saved', 'Anna*, Boris 1940-, Dana, Emil | Anna+Boris:']);
    // A child was added to them meanwhile.
    expect(await both(['add', 'Gita Stará', { type: 'child', personId: 'c' }], ['remove', 'c'])).toEqual(['hasChildren', `${base.replace('Emil', 'Emil, Gita')} | Cyril: Gita`]);
    // Each valid on its own: together two people would marry the same one, have three parents, or be their own ancestors.
    expect(await both(FIRST.link, ['add', 'Emil Malý', { type: 'spouse', personId: 'c' }, { personId: 'e' }])).toEqual(['changedElsewhere', `${base} | Cyril+Dana:`]);
    const parents = [['add', 'Dana Nová', { type: 'parent', personId: 'a' }, { personId: 'd' }], ['add', 'Emil Malý', { type: 'parent', personId: 'a' }, { personId: 'e' }]];
    expect(await both(...parents)).toEqual(['saved', `${base} | Dana+Emil: Anna`]);
    expect(await both(['add', 'Dana Nová', { type: 'child', personId: 'c' }, { personId: 'd' }], parents[0])).toEqual(['changedElsewhere', `${base} | Cyril: Dana`]);
    expect((await both(['change', 'b', { birthDate: '1990' }], ['change', 'b', { deathDate: '1980' }]))[0]).toBe('dateOrder');
    expect((await both(['add', 'Gita Stará', { type: 'child', familyId: 'f1' }], ['add', 'Gita Stará', { type: 'child', familyId: 'f1' }]))[0]).toBe('duplicateName');
    // Two people start the tree.
    const nobody = { ...ARCHIVE, tree: { rootId: null, people: [], families: [] }, suggestions: [] };
    expect(await both(['add', 'Gita Stará', { type: 'self' }], ['add', 'Hugo Starý', { type: 'self' }], nobody)).toEqual(['startedElsewhere', 'Gita*']);
    // One suggestion, confirmed twice or dismissed in the meantime.
    expect(await both(['suggestion', ['s2'], true], ['suggestion', ['s2'], true])).toEqual(['suggestionHandled', `${base.replace('Emil', 'Emil, Filip')} Filip`]);
    expect(await both(['suggestion', ['s2'], false], ['suggestion', ['s2'], true])).toEqual(['suggestionHandled', base]);
    await close?.();
  });

  test(`an outdated copy of the family tree does not rename anyone back: ${storage}`, async ({ context, browser, baseURL }) => {
    const { one, two, stored, fill, close } = await setUp({ context, browser, baseURL });
    await fill(ARCHIVE);
    await load(one, stored); await load(two, stored);
    // A namesake who is tagged on a photo, and a new name: both unknown to the second device.
    await act(one, 'change', 'c', { firstName: 'Cyprián' });
    await act(one, 'add', 'Dana Nová', { type: 'child', familyId: 'f1' }, { createNew: true, birthDate: '1980' });
    const before = summary(await stored());
    await act(two, 'change', 'b', { firstName: 'Bruno' });
    const after = summary(await stored());
    expect(after.photos).toEqual(before.photos.map(([id, people, ids]) => [id, people.map(name => name === 'Boris Starý' ? 'Bruno Starý' : name), ids]));
    expect(after.documents[0][0][0].name).toBe('Cyprián Starý');
    expect(after.documents[0][1][0].name).toBe('Bruno Starý');
    expect(after.tree).toContain('Dana 1980-');
    await close?.();
  });
}

/** Everyone who is named on a photo or in a document has that name in the tree. */
const expectNames = async (stored, name) => {
  const { tree, photos, documents } = await stored();
  expect({ tree: tree.people.find(person => person.id === 'c').name, photo: photos.find(photo => photo.id === 'pc').people, sender: documents[0].senders[0].name })
    .toEqual({ tree: name, photo: [name], sender: name });
};

test.describe('a rename while another device renames', () => {
  let archive;
  test.beforeEach(async ({ context, browser, baseURL }) => {
    archive = await devices.cloud({ context, browser, baseURL });
    archive.start = async (content = ARCHIVE) => { await archive.fill(content); await load(archive.one, archive.stored); await load(archive.two, archive.stored); };
    /** Runs `then` each time when the second device has read the photos and documents. Returns how often that was. */
    archive.whenListed = async then => {
      const count = { lists: 0 };
      await archive.two.exposeFunction('listed', () => then(++count.lists));
      await archive.two.evaluate(async () => {
        const { adapter } = (await import('/services/storageService.ts')).storageService, { loadTagged } = adapter;
        adapter.loadTagged = async progress => { const found = await loadTagged.call(adapter, progress); await window.listed(); return found; };
      });
      return count;
    };
  });
  test.afterEach(() => archive.close());

  test('the same person: the photos and documents are looked for under the new name', async () => {
    const { one, two, stored, start, whenListed } = archive;
    await start();
    const count = await whenListed(async number => { if (number === 1) await act(one, 'change', 'c', { firstName: 'Cyprián' }); });
    await act(two, 'change', 'c', { firstName: 'Cecil' });
    await expectNames(stored, 'Cecil Starý');
    expect(count.lists).toBe(2);
    // Nothing is read again for other changes, and nothing at all when nobody is renamed.
    await act(two, 'change', 'c', { birthDate: '1970' });
    expect(count.lists).toBe(2);
  });

  test('another edit elsewhere is no reason to read everything again', async () => {
    const { one, two, stored, start, whenListed } = archive;
    await start();
    const count = await whenListed(() => act(one, 'change', 'c', { birthDate: '1970' }));
    await act(two, 'change', 'c', { firstName: 'Cecil' });
    await expectNames(stored, 'Cecil Starý');
    expect((await stored()).tree.people.find(person => person.id === 'c').birthDate).toBe('1970');
    expect(count.lists).toBe(1);
  });

  test('when the save itself meets the other one', async () => {
    const { two, stored, start, whenListed, servers, data } = archive;
    await start();
    const count = await whenListed(() => {});
    let done = false;
    // The other device is done right before this commit, which is then refused and tried again.
    servers[1].refuse = body => {
      if (done || !body.includes('Cecil')) return false;
      done = true;
      const project = data[PROJECT], person = project.archive.familyTree.people.find(({ id }) => id === 'c');
      Object.assign(person, { name: 'Cyprián Starý', firstName: 'Cyprián' });
      project.photos.pc.people = ['Cyprián Starý'];
      project.documents.dc.senders = [{ name: 'Cyprián Starý', personId: 'c' }];
      return false;
    };
    await act(two, 'change', 'c', { firstName: 'Cecil' });
    expect(done).toBe(true);
    await expectNames(stored, 'Cecil Starý');
    expect(count.lists).toBe(2);
  });

  test('a different person with the same name', async () => {
    const { one, two, stored, start, whenListed } = archive;
    const namesake = { id: 'n', name: 'Cyril Starý', firstName: 'Cyril', lastName: 'Starý', birthDate: '1900' };
    await start({ ...ARCHIVE, tree: { ...TREE, people: [...TREE.people, namesake] }, photos: [
      { id: 'pc', people: ['Cyril Starý'], personIds: ['c'] }, { id: 'pn', people: ['Cyril Starý'], personIds: ['n'] }, { id: 'both', people: ['Cyril Starý', 'Cyril Starý'], personIds: ['c', 'n'] }] , documents: [{ id: 'dc', senders: [{ name: 'Cyril Starý', personId: 'c' }], recipients: [{ name: 'Cyril Starý', personId: 'n' }] }] });
    await whenListed(async number => { if (number === 1) await act(one, 'change', 'n', { firstName: 'Cyprián' }); });
    await act(two, 'change', 'c', { firstName: 'Cecil' });
    await expectNames(stored, 'Cecil Starý');
    const { photos, documents } = await stored();
    expect(Object.fromEntries(photos.map(({ id, people }) => [id, people]))).toEqual({ pc: ['Cecil Starý'], pn: ['Cyprián Starý'], both: ['Cecil Starý', 'Cyprián Starý'] });
    expect(documents[0].recipients[0].name).toBe('Cyprián Starý');
  });

  test('when it never comes to an end, nothing is written', async () => {
    const { one, two, stored, start, whenListed } = archive;
    await start();
    const count = await whenListed(number => act(one, 'change', 'c', { firstName: `Cyprián${'x'.repeat(number)}` }));
    expect(await attempt(two, 'change', 'c', { firstName: 'Cecil' })).toBe('The archive did not answer.');
    expect(count.lists).toBe(5);
    await expectNames(stored, 'Cypriánxxxxx Starý');
  });
});

/** Runs `namesSaved` when the names are changed and the tree is not yet; the save of the tree then fails or goes on. */
const interfere = async succeeds => {
  const { adapter } = (await import('/services/storageService.ts')).storageService, { changeTree } = adapter;
  let calls = 0;
  // The first call finds out that names change, the second one saves the tree after them.
  adapter.changeTree = async (...args) => {
    if (++calls === 2) { await window.namesSaved(); if (!succeeds) throw new Error('Full'); }
    return changeTree.apply(adapter, args);
  };
};

for (const storage of ['browser', 'folder']) {
  test(`two tabs rename the same person at once: ${storage}`, async ({ context }) => {
    const { one, two, stored, fill } = await devices[storage]({ context });
    await fill(ARCHIVE);
    await load(one, stored); await load(two, stored);
    // The first one has changed the photos, but not the tree yet.
    await one.evaluate(async () => {
      const { adapter } = (await import('/services/storageService.ts')).storageService, { savePhotoPeople } = adapter;
      window.named = new Promise(resolve => {
        adapter.savePhotoPeople = async (...changes) => { await savePhotoPeople.call(adapter, ...changes); resolve(); await new Promise(done => setTimeout(done, 1500)); };
      });
    });
    const first = act(one, 'change', 'c', { firstName: 'Cyprián' });
    await one.evaluate(() => window.named);
    await act(two, 'change', 'c', { firstName: 'Cecil' });
    await first;
    await expectNames(stored, 'Cecil Starý');
  });

  for (const endless of [false, true]) test(`the tree is saved by something else ${endless ? 'every time' : 'once'} between the names and the tree: ${storage}`, async ({ context }) => {
    const { one, two, stored, fill } = await devices[storage]({ context });
    await fill({ ...ARCHIVE, photos: [{ id: 'pc', people: ['Cyril Starý'], personIds: ['c'] }] });
    await load(one, stored); await load(two, stored);
    // Like a tab with an older version, or a synchronised folder: it does not wait for its turn.
    let times = 0;
    await one.exposeFunction('namesSaved', () => (endless || !times) && two.evaluate(async lastName => {
      const { adapter } = (await import('/services/storageService.ts')).storageService;
      await adapter.changeTree(['tree'], ({ tree }) => ({ tree: { ...tree, people: tree.people.map(person => person.id === 'c' ? { ...person, name: `Cyril ${lastName}`, lastName } : person) } }), () => {});
    }, `Nový${'x'.repeat(times++)}`));
    await one.evaluate(async () => {
      const { adapter } = (await import('/services/storageService.ts')).storageService, { savePhotoPeople } = adapter;
      let forward = false; // the names are changed, then changed back
      adapter.savePhotoPeople = async (...changes) => { forward = !forward; await savePhotoPeople.call(adapter, ...changes); if (forward) await window.namesSaved(); };
    });
    if (endless) {
      expect(await attempt(one, 'change', 'c', { firstName: 'Cyprián' })).toBe('The family tree changed while it was being saved.');
      expect(times).toBe(6);
      await expectNames(stored, 'Cyril Novýxxxxx');
    } else {
      await act(one, 'change', 'c', { firstName: 'Cyprián' });
      await expectNames(stored, 'Cyprián Nový');
    }
  });

  for (const outcome of ['fails', 'fails for now, then succeeds']) test(`a rename that ${outcome} leaves alone what another tab saved meanwhile: ${storage}`, async ({ context }) => {
    const { one, two, stored, fill } = await devices[storage]({ context });
    const succeeds = outcome !== 'fails', face = { id: 'f1', name: 'Cyril Starý', x: 10, y: 10 };
    await fill({ ...ARCHIVE,
      photos: [{ id: 'pc', people: ['Boris Starý', 'Cyril Starý'], faceTags: [face], unconfirmed: { people: [{ name: 'Cyril Starý' }] } }, { id: 'off', people: ['Cyril Starý', 'Boris Starý'] }, { id: 'same', people: ['Cyril Starý', 'Boris Starý'] }],
      documents: DOCUMENTS });
    await load(one, stored); await load(two, stored);
    await one.exposeFunction('namesSaved', () => two.evaluate(async succeeds => {
      const { storageService: storage } = await import('/services/storageService.ts');
      const photos = await storage.loadPhotos(), documents = await storage.loadDocuments();
      const [pc, off] = ['pc', 'off'].map(id => photos.find(photo => photo.id === id)), dc = documents.find(({ id }) => id === 'dc');
      window.seen = pc.people;
      await storage.savePhoto({ ...pc, people: [...pc.people, 'Dana Nová'], faceTags: [{ ...pc.faceTags[0], x: 20 }, { id: 'f2', name: 'Dana Nová', x: 50, y: 50 }], unconfirmed: { people: [...pc.unconfirmed.people, { name: 'Dana Nová' }] }, description: 'Picnic' }, pc);
      await storage.savePhoto({ ...off, people: ['Boris Starý'] }, off);
      await storage.saveDocument({ ...dc, senders: [{ ...dc.senders[0], unconfirmed: true }, { name: 'Dana Nová' }], recipients: [], notes: 'Found' });
      if (succeeds) await storage.adapter.changeTree(['tree'], ({ tree }) => ({ tree: { ...tree, people: tree.people.map(person => person.id === 'b' ? { ...person, birthDate: '1941' } : person) } }), () => {});
    }, succeeds));
    await one.evaluate(interfere, succeeds);
    expect(await attempt(one, 'change', 'c', { firstName: 'Cyprián' })).toBe(succeeds ? 'saved' : 'Full');
    expect(await two.evaluate(() => window.seen)).toEqual(['Boris Starý', 'Cyprián Starý']);
    const name = succeeds ? 'Cyprián Starý' : 'Cyril Starý', { tree, photos, documents } = await stored();
    const photo = id => photos.find(photo => photo.id === id);
    expect(tree.people.find(({ id }) => id === 'c').name).toBe(name);
    expect(photo('pc')).toMatchObject({ people: ['Boris Starý', name, 'Dana Nová'], description: 'Picnic' });
    expect(photo('pc').faceTags).toMatchObject([{ id: 'f1', name, x: 20 }, { id: 'f2', name: 'Dana Nová' }]);
    expect(photo('pc').unconfirmed.people.map(({ name }) => name).sort()).toEqual([name, 'Dana Nová'].sort());
    expect(photo('off').people).toEqual(['Boris Starý']);
    expect(photo('same').people).toEqual([name, 'Boris Starý']);
    expect(documents[0]).toMatchObject({ senders: [{ name, unconfirmed: true }, { name: 'Dana Nová' }], recipients: [], notes: 'Found' });
  });

  for (const succeeds of [false, true]) test(`a photo and a document deleted during a rename that ${succeeds ? 'succeeds' : 'fails'} stay deleted: ${storage}`, async ({ context }) => {
    const { one, two, stored, fill } = await devices[storage]({ context });
    await fill({ ...ARCHIVE, photos: ['gone', 'pc'].map(id => ({ id, people: ['Cyril Starý'] })), documents: ['gone', 'dc'].map(id => ({ id, senders: [{ name: 'Cyril Starý' }] })) });
    await load(one, stored); await load(two, stored);
    await one.exposeFunction('namesSaved', () => two.evaluate(async succeeds => {
      const { storageService: storage } = await import('/services/storageService.ts');
      await storage.deletePhoto('gone'); await storage.deleteDocument('gone');
      if (succeeds) await storage.adapter.changeTree(['tree'], ({ tree }) => ({ tree: { ...tree, people: tree.people.map(person => person.id === 'b' ? { ...person, birthDate: '1941' } : person) } }), () => {});
    }, succeeds));
    await one.evaluate(interfere, succeeds);
    expect(await attempt(one, 'change', 'c', { firstName: 'Cyprián' })).toBe(succeeds ? 'saved' : 'Full');
    const { photos, documents } = await stored(), name = succeeds ? 'Cyprián Starý' : 'Cyril Starý';
    expect(photos.map(({ id, people }) => [id, people])).toEqual([['pc', [name]]]);
    expect(documents.map(({ id, senders }) => [id, senders[0].name])).toEqual([['dc', name]]);
  });

  test(`a photo or document whose name cannot be taken back does not keep the others from it: ${storage}`, async ({ context }) => {
    const { one, stored, fill } = await devices[storage]({ context });
    const both = { senders: [{ name: 'Cyril Starý' }] };
    await fill({ ...ARCHIVE, photos: ['p1', 'p2', 'p3'].map(id => ({ id, people: ['Cyril Starý'] })), documents: [{ id: 'd1', ...both }, { id: 'd2', ...both }] });
    await load(one, stored);
    await one.evaluate(async () => {
      const { storageService: storage } = await import('/services/storageService.ts'), { adapter } = storage, { changeTree, savePhotoPeople } = adapter;
      let calls = 0;
      adapter.changeTree = async (...args) => {
        if (++calls < 2) return changeTree.apply(adapter, args);
        const store = storage.documentStore(adapter), { changePeople } = store;
        adapter.savePhotoPeople = async (ids, change) => { if (ids.includes('p1')) throw new Error('Broken'); await savePhotoPeople.call(adapter, ids, change); };
        store.changePeople = async (id, change) => { if (id === 'd1') throw new Error('Broken'); await changePeople.call(store, id, change); };
        throw new Error('Full');
      };
    });
    expect(await attempt(one, 'change', 'c', { firstName: 'Cyprián' })).toBe('namesNotRestored');
    const { photos, documents } = await stored();
    expect(Object.fromEntries(photos.map(({ id, people }) => [id, people[0]]))).toEqual({ p1: 'Cyprián Starý', p2: 'Cyril Starý', p3: 'Cyril Starý' });
    expect(Object.fromEntries(documents.map(({ id, senders }) => [id, senders[0].name]))).toEqual({ d1: 'Cyprián Starý', d2: 'Cyril Starý' });
  });
}

test('two people who could not be told apart before are no reason to refuse other changes of them', async ({ context }) => {
  const { one, stored, fill } = await devices.browser({ context });
  // Both daughters inherit the maiden name of their father.
  const tree = { rootId: 'j', people: [{ id: 'j', name: 'Ján Malý', firstName: 'Ján', lastName: 'Malý', relationshipGender: 'male' },
    ...['d1', 'd2', 'x'].map(id => ({ id, name: 'Dana Nová', firstName: 'Dana', lastName: 'Nová', ...(id === 'x' ? { maidenName: 'Iná' } : {}) }))],
  families: [{ id: 'f', parentIds: ['j'], childIds: ['d1', 'd2'] }] };
  await fill({ tree });
  await load(one, stored);
  expect(await attempt(one, 'change', 'd1', { maidenName: 'Malý', locations: ['Nitra'] })).toBe('saved');
  expect((await stored()).tree.people.find(person => person.id === 'd1')).toMatchObject({ maidenName: 'Malý', locations: ['Nitra'] });
  // Still refused: this would make two more people the same.
  await load(one, stored);
  expect(await one.evaluate(async () => {
    const { applyTreeEdit, treeEdit } = await import('/utils/treeChanges.ts');
    const { tree } = window.device, next = { ...tree, people: tree.people.map(person => person.id === 'd1' ? { ...person, maidenName: 'Iná' } : person) };
    try { applyTreeEdit(tree, treeEdit(tree, next)); return 'saved'; } catch (error) { return error.code; }
  })).toBe('duplicateName');
});

test('random edits of two copies of a tree: everything both did is there, or the second is refused', async ({ page, context }) => {
  await offline(context);
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { addFamilyMember, removeFamilyMember, updateFamilyMember, validateFamilyTree } = await import('/utils/familyTree.ts');
    const { applyTreeEdit, treeEdit } = await import('/utils/treeChanges.ts');
    const { sameValue } = await import('/utils/photoChanges.ts');
    let seed = 7;
    const random = count => {
      seed = seed + 0x6D2B79F5 | 0;
      let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
      value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
      return ((value ^ value >>> 14) >>> 0) % count;
    };
    const pick = list => list[random(list.length)];
    let names = 0;
    const change = tree => {
      const person = pick(tree.people), family = pick(tree.families);
      const choices = [
        () => addFamilyMember(tree, `Person ${++names}`, { type: pick(['parent', 'spouse', 'child']), personId: person.id }),
        () => addFamilyMember(tree, `Person ${++names}`, { type: 'child', familyId: family.id }),
        () => { const other = pick(tree.people); return addFamilyMember(tree, other.name, { type: pick(['parent', 'spouse', 'child']), personId: person.id }, { personId: other.id }); },
        () => removeFamilyMember(tree, person.id === tree.rootId && random(10) ? '' : person.id), // without a starting person little else is possible
        () => updateFamilyMember(tree, person.id, { ...person, firstName: `Renamed ${++names}` }),
        () => updateFamilyMember(tree, person.id, { ...person, lastName: `Surname ${++names}` }),
        // Namesakes, whose maiden name is typed or comes from the father.
        () => addFamilyMember(tree, `${pick(['Eva', 'Ida'])} ${pick(['Biela', 'Sivá'])}`, { type: 'child', personId: person.id }, { createNew: true }),
        () => updateFamilyMember(tree, person.id, { ...person, firstName: pick(['Eva', 'Ida']), lastName: pick(['Biela', 'Sivá']), maidenName: pick([undefined, '', 'Biela', 'Sivá']) }),
        () => updateFamilyMember(tree, person.id, { ...person, maidenName: pick([undefined, '', 'Biela', 'Sivá']) }),
        () => updateFamilyMember(tree, person.id, { ...person, relationshipGender: pick(['male', 'female']) }),
        () => updateFamilyMember(tree, person.id, { ...person, birthDate: String(1900 + random(50)), locations: [`Place ${random(4)}`, ...(person.locations || [])] }),
        () => updateFamilyMember(tree, person.id, { ...person, living: undefined, deathDate: String(1950 + random(50)) }),
        // The app has no button for it, but a tree without the link is a valid one.
        () => validateFamilyTree({ ...tree, families: tree.families.map(item => item === family ? { ...item, childIds: item.childIds.slice(1) } : item).filter(({ parentIds, childIds }) => parentIds.length === 2 || childIds.length) }),
      ];
      try { return pick(choices)(); } catch { return tree; }
    };
    const several = (tree, count) => { for (let step = 0; step < count; step++) tree = change(tree); return tree; };
    const links = ({ families }) => families.flatMap(({ parentIds, childIds }) => childIds.flatMap(child => parentIds.map(parent => `${parent}>${child}`)));
    const couples = ({ families }) => families.filter(({ parentIds }) => parentIds.length === 2).map(({ parentIds }) => [...parentIds].sort().join('+'));
    const count = { merged: 0, nothing: 0 }, wrong = [];
    for (let round = 0; round < 6000 && wrong.length < 3; round++) {
      const base = several(addFamilyMember({ rootId: null, people: [], families: [] }, 'First Person', { type: 'self' }), 3 + random(12));
      const steps = 1 + random(4), one = several(base, 1 + random(4)), two = several(base, steps);
      const edit = treeEdit(base, two);
      const problem = text => wrong.push({ text, base, one, two });
      // On the copy it was made in, an edit gives exactly what the user saw. The order may differ.
      const sorted = tree => ({ ...tree, people: [...tree.people].sort((a, b) => a.id < b.id ? -1 : 1), families: tree.families.map(({ parentIds, childIds }) => [[...parentIds].sort(), [...childIds].sort()].join(';')).sort() });
      if (!edit) { count.nothing++; if (!sameValue(sorted(base), sorted(two))) problem('missed'); continue; }
      try { if (!sameValue(sorted(applyTreeEdit(base, edit)), sorted(two))) problem('not the same'); }
      // Several steps in one may end with namesakes that a father's new surname made alike in between. The app sends each step by itself.
      catch (error) { if (steps === 1 || error.code !== 'duplicateName') problem(`refused: ${error}`); }
      let merged;
      const before = JSON.stringify(one);
      try { merged = applyTreeEdit(one, edit); } catch (error) { if (!error.code || error.code === 'invalidTree') problem(String(error)); count[error.code] = (count[error.code] || 0) + 1; }
      if (JSON.stringify(one) !== before) problem('changed what is stored');
      if (!merged) continue;
      count.merged++;
      validateFamilyTree(merged);
      if (!sameValue(sorted(applyTreeEdit(merged, edit)), sorted(merged))) problem('not the same when made twice');
      // The model: every person with every field by itself, and every link by itself.
      const byId = tree => new Map(tree.people.map(person => [person.id, person]));
      const [was, first, second, now] = [base, one, two, merged].map(byId);
      const here = id => second.has(id) || first.has(id) && !was.has(id);
      const expected = [...new Set([...first.keys(), ...second.keys()])].filter(id => here(id) && (first.has(id) || !was.has(id))).sort();
      if (expected.join() !== [...now.keys()].sort().join()) problem('people');
      for (const id of expected) for (const field of ['firstName', 'lastName', 'birthDate', 'deathDate']) {
        const [old, mine, theirs] = [was, second, first].map(people => people.get(id)?.[field]);
        if ((now.get(id)?.[field] ?? null) !== ((!first.has(id) || second.has(id) && mine !== old ? mine : theirs) ?? null)) problem(`${field} of ${id}`);
      }
      for (const of of [links, couples]) {
        const alive = link => link.split(/[>+]/).every(id => now.has(id));
        const [oldLinks, theirs, mine, found] = [base, one, two, merged].map(tree => new Set(of(tree)));
        // A child who was taken out of a family is not a child of the parent who joined it meanwhile either.
        const apart = link => [...oldLinks].some(old => old.split('>')[1] === link.split('>')[1] && !mine.has(old));
        for (const link of theirs) if (alive(link) && !(of === links && apart(link)) && !(oldLinks.has(link) && !mine.has(link)) && !found.has(link)) problem(`lost ${link}`);
        for (const link of mine) if (alive(link) && !oldLinks.has(link) && !found.has(link)) problem(`not made ${link}`);
        for (const link of oldLinks) if (alive(link) && !mine.has(link) && !theirs.has(link) && found.has(link)) problem(`back again ${link}`);
      }
    }
    return { count, wrong };
  });
  expect(result.wrong.map(({ text }) => text)).toEqual([]);
  console.log('random edits:', JSON.stringify(result.count));
  expect(result.count.merged).toBeGreaterThan(4000);
});

test('a large tree is saved as fast as before', async ({ page, context }) => {
  await offline(context);
  await page.goto('/');
  const times = await page.evaluate(async () => {
    const { addFamilyMember } = await import('/utils/familyTree.ts');
    const { treeEdit } = await import('/utils/treeChanges.ts');
    const { storageService } = await import('/services/storageService.ts');
    // Every couple has two children, who marry: 700 people.
    const people = [], families = [];
    for (let index = 0; index < 700; index++) people.push({ id: `p${index}`, name: `Person ${index}`, firstName: 'Person', lastName: String(index), birthDate: String(1000 + index) });
    for (let couple = 0; couple < 350; couple++) families.push({ id: `f${couple}`, parentIds: [`p${couple * 2}`, `p${couple * 2 + 1}`], childIds: [2 * couple + 1, 2 * couple + 2].filter(next => next < 350).map(next => `p${next * 2}`) });
    const tree = { rootId: 'p0', people, families };
    await storageService.saveFamilyTree(tree);
    const time = async work => { const start = performance.now(); await work(); return performance.now() - start; };
    const next = addFamilyMember(tree, 'New Person', { type: 'child', familyId: 'f0' });
    const whole = [], edit = [];
    for (let round = 0; round < 5; round++) {
      whole.push(await time(() => storageService.saveFamilyTree(tree)));
      edit.push(await time(() => storageService.editFamilyTree(treeEdit(tree, next))));
    }
    return [whole, edit].map(list => Math.round(list.sort((a, b) => a - b)[2]));
  });
  console.log('700 people, ms: whole tree', times[0], 'edit', times[1]);
  expect(times[1]).toBeLessThan(400);
});

test.describe('in the app, in the cloud', () => {
  test.describe.configure({ timeout: 45_000 });
  const signIn = (page, user) => page.evaluate(async user => {
    const { firebaseAppFor } = await import('/services/firebaseApp.ts');
    const { storageService } = await import('/services/storageService.ts');
    const auth = await import((await (await fetch('/services/firebaseApp.ts')).text()).match(/"([^"]*firebase_auth[^"]*)"/)[1]);
    await auth.signInWithCustomToken(auth.getAuth(firebaseAppFor(storageService.cloudConfig())), user);
  }, user);
  const openTree = page => page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
  /** The tree open on the first device, and a second one that knows the same tree. */
  const setUp = async ({ context, browser, baseURL }, content = ARCHIVE) => {
    const archive = await devices.cloud({ context, browser, baseURL });
    const { one, two, servers: [server], stored } = archive;
    const dialogs = [];
    let answer = 'accept';
    one.on('dialog', dialog => { dialogs.push(dialog.type() === 'beforeunload' ? 'leave?' : dialog.message()); return dialog[answer](); });
    await signIn(one, 'anna');
    await signIn(two, 'eva');
    await archive.fill(content);
    await act(two, 'load');
    await one.reload();
    await openTree(one);
    const details = one.locator('#family-tree-details'), card = name => one.getByRole('button', { name: `Select ${name}`, exact: true });
    await expect(card('Anna Stará')).toBeVisible();
    server.commits.length = 0;
    return { ...archive, server, dialogs, details, card, answerDialogs: next => { answer = next; },
      tree: async () => show((await stored()).tree),
      form: details.getByRole('form', { name: 'Edit details', exact: true }),
      /** Opens the form of a person. */
      edit: async name => { await card(name).click(); await details.getByRole('button', { name: 'Edit details', exact: true }).click(); },
      save: () => details.getByRole('button', { name: 'Save person', exact: true }).click(),
      add: async (kind, to, name) => {
        await card(to).click();
        await details.getByRole('button', { name: `Add ${kind}`, exact: true }).click();
        const dialog = one.getByRole('dialog', { name: `Add ${kind}`, exact: true });
        await dialog.locator('input').first().fill(name);
        await dialog.locator('input').first().press('Enter');
      },
      waiting: one.getByText('Not saved yet:'), lost: one.getByRole('alert').filter({ hasText: 'could not be saved and are not in the archive' }) };
  };
  const online = async (page, server) => { server.online = true; await page.evaluate(() => window.dispatchEvent(new Event('online'))); };
  const settled = page => expect.poll(() => page.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsavedWork()), { timeout: 30_000 }).toBe(false);
  let archive;
  const base = 'Anna*, Boris 1940-, Cyril, Dana, Emil | Anna+Boris: Cyril';
  test.beforeEach(async ({ context, browser, baseURL }) => { archive = await setUp({ context, browser, baseURL }); });
  test.afterEach(() => archive.close());

  test('a save shows what another device did meanwhile, and leaves the open person where they are', async () => {
    const { one, two, edit, form, save, card, details, tree } = archive;
    await edit('Boris Starý');
    await form.getByRole('textbox', { name: 'Location 1', exact: true }).fill('Bratislava');
    // Moves everyone in the picture.
    await act(two, 'add', 'Gita Stará', { type: 'child', familyId: 'f1' });
    await act(two, 'add', 'Hana Stará', { type: 'child', familyId: 'f1' });
    await act(two, 'change', 'b', { birthDate: '1941', firstName: 'Bruno' });
    const before = await card('Boris Starý').boundingBox();
    await save();
    await expect(form).toHaveCount(0);
    await expect(details.getByRole('heading', { name: 'Bruno Starý (1941 - ?)', exact: true })).toBeVisible();
    await expect(details.getByText('Bratislava', { exact: true })).toBeVisible();
    await expect(card('Gita Stará')).toHaveCount(1);
    const after = await card('Bruno Starý').boundingBox();
    expect([after.x, after.y].map(Math.round)).toEqual([before.x, before.y].map(Math.round));
    expect(await tree()).toBe('Anna*, Bruno 1941-, Cyril, Dana, Emil, Gita, Hana | Anna+Bruno: Cyril Gita Hana');
    // The names on the photos follow the other device's new name as well.
    await one.getByRole('link', { name: 'Photos', exact: true }).first().click();
    const search = one.getByPlaceholder('Search memories, people, places...');
    await search.fill('Bruno');
    await expect(one.getByText(/^1 photos/)).toBeVisible();
    await search.fill('Boris');
    await expect(one.getByText(/^0 photos/)).toBeVisible();
  });

  test('a form saves only what was typed in it, also when others changed that person while it was open', async () => {
    const { one, two, server, add, edit, form, save, waiting, stored, card } = archive;
    server.online = false;
    await add('child', 'Boris Starý', 'Gita Stará');
    await expect(waiting).toBeVisible({ timeout: 15_000 });
    await edit('Cyril Starý');
    await form.getByRole('textbox', { name: 'Location 1', exact: true }).fill('Košice');
    await act(two, 'change', 'c', { firstName: 'Cyprián', birthDate: '1970' });
    await online(one, server);
    await expect(card('Cyprián Starý')).toBeVisible({ timeout: 20_000 });
    await expect(waiting).toHaveCount(0);
    await expect(form.getByRole('textbox', { name: 'Location 1', exact: true })).toHaveValue('Košice');
    await save();
    await expect(form).toHaveCount(0);
    expect((await stored()).tree.people.find(person => person.id === 'c')).toEqual({ id: 'c', name: 'Cyprián Starý', firstName: 'Cyprián', lastName: 'Starý', birthDate: '1970', locations: ['Košice'] });
  });

  test('opened offline after a rename, the app shows the tree, the photos and the documents as they were saved', async () => {
    const { one, server, edit, form, save, card, details } = archive;
    await edit('Cyril Starý');
    await form.getByRole('textbox', { name: 'First name', exact: true }).fill('Cyprián');
    await save();
    await expect(form).toHaveCount(0);
    const kept = () => one.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts');
      const fs = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
      const read = async (...path) => (await fs.getDocFromCache(fs.doc(storageService.adapter.db, ...path))).data();
      return [(await read('archive', 'familyTree')).people.find(person => person.id === 'c').name, (await read('photos', 'pc')).people[0], (await read('documents', 'dc')).senders[0].name];
    });
    await expect.poll(kept).toEqual(Array(3).fill('Cyprián Starý')); // copied after the save, without holding it up
    server.online = false;
    await one.reload();
    await openTree(one);
    await card('Cyprián Starý').click({ timeout: 20_000 });
    await expect(details.getByText(/^1 tagged photo/)).toBeVisible();
  });

  test('what was typed about someone who was removed elsewhere stays, with the reason', async () => {
    const { two, edit, form, save, card, tree, dialogs } = archive;
    await edit('Cyril Starý');
    await form.getByRole('textbox', { name: 'Location 1', exact: true }).fill('Košice');
    await act(two, 'remove', 'c');
    await save();
    await expect(form.getByRole('alert')).toContainText('was removed from the family tree on another device');
    await expect(form.getByRole('textbox', { name: 'Location 1', exact: true })).toHaveValue('Košice');
    await expect(card('Cyril Starý')).toHaveCount(0);
    expect(await tree()).toBe('Anna*, Boris 1940-, Dana, Emil | Anna+Boris:');
    await form.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(archive.details.getByRole('heading', { name: 'Anna Stará (? - ?)', exact: true })).toBeVisible();
    expect(dialogs).toEqual([]);
  });

  test('edits made offline are shown as not saved, and join what others saved meanwhile', async () => {
    const { one, two, server, add, edit, form, save, card, waiting, tree, dialogs, answerDialogs, lost } = archive;
    server.online = false;
    await add('child', 'Boris Starý', 'Gita Stará');
    await expect(waiting).toBeVisible({ timeout: 15_000 });
    await expect(card('Gita Stará')).toBeVisible();
    // The next one builds on it.
    await edit('Gita Stará');
    await form.getByRole('textbox', { name: 'First name', exact: true }).fill('Greta');
    await save();
    await expect(form).toHaveCount(0);
    await edit('Cyril Starý');
    await form.getByRole('textbox', { name: 'First name', exact: true }).fill('Cyprián');
    await save();
    await expect(form).toHaveCount(0);
    await expect(archive.details.getByText(/^1 tagged photo/)).toBeVisible(); // still tagged under the old name
    await act(two, 'change', 'b', { birthDate: '1941' });
    await act(two, 'add', 'Emil Malý', { type: 'parent', personId: 'a' }, { personId: 'e' });
    answerDialogs('dismiss');
    await one.close({ runBeforeUnload: true });
    await expect.poll(() => dialogs).toEqual(['leave?']);
    // Signing out would lose them.
    await one.getByRole('button', { name: /^Sign out/ }).click();
    await expect.poll(() => dialogs.length, { timeout: 15_000 }).toBe(2);
    expect(dialogs[1]).toContain('Not everything is saved yet');
    await expect(waiting).toBeVisible();
    expect(await tree()).toBe('Anna*, Boris 1941-, Cyril, Dana, Emil | Anna+Boris: Cyril | Emil: Anna');
    // Closing Settings loads the archive again: from this device, as it is offline.
    await one.getByRole('button', { name: 'Settings', exact: true }).click();
    await one.getByRole('button', { name: /^Close: / }).click();
    await expect(card('Greta Stará')).toBeVisible({ timeout: 20_000 });
    await expect(waiting).toBeVisible();
    answerDialogs('accept');
    await online(one, server);
    await expect.poll(tree, { timeout: 40_000 }).toBe('Anna*, Boris 1941-, Cyprián, Dana, Emil, Greta | Anna+Boris: Cyprián Greta | Emil: Anna');
    await settled(one);
    await expect(waiting).toHaveCount(0);
    await expect(lost).toHaveCount(0);
    expect((await archive.stored()).photos.map(photo => photo.people[0]).sort()).toEqual(['Boris Starý', 'Cyprián Starý', 'Dana Nová']);
  });

  test('an edit made offline that no longer fits is named until the user dismisses it', async () => {
    const { one, two, server, edit, form, save, waiting, lost, tree, add } = archive;
    server.online = false;
    await edit('Cyril Starý');
    await form.getByRole('combobox', { name: 'Date of birth precision', exact: true }).selectOption('year');
    await form.getByRole('spinbutton', { name: 'Date of birth year', exact: true }).fill('1970');
    await save();
    await expect(waiting).toBeVisible({ timeout: 15_000 });
    await add('spouse', 'Cyril Starý', 'Gita Stará');
    await expect(one.getByRole('button', { name: 'Select Gita Stará', exact: true })).toBeVisible();
    await add('child', 'Boris Starý', 'Hugo Starý');
    await act(two, 'remove', 'c');
    await online(one, server);
    await expect(lost).toContainText('Cyril Starý (? - ?): Date of birth: 1970', { timeout: 40_000 });
    await expect(lost).toContainText('Added: Gita Stará (? - ?)');
    await expect(lost).toContainText('Related: Cyril Starý (1970 - ?) + Gita Stará (? - ?)');
    await expect(lost).not.toContainText('Hugo');
    await expect(waiting).toHaveCount(0);
    expect(await tree()).toBe('Anna*, Boris 1940-, Dana, Emil, Hugo | Anna+Boris: Hugo');
    const asks = () => one.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsentWork());
    expect(await asks()).toBe(true);
    await lost.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(lost).toHaveCount(0);
    expect(await asks()).toBe(false);
  });

  test('a lost answer: nobody is added twice, and an edit is made again only where that undoes nothing', async () => {
    const { one, two, server, add, edit, form, save, waiting, lost, tree } = archive;
    const rename = async (from, to) => { await edit(from); await form.getByRole('textbox', { name: 'First name', exact: true }).fill(to); await save(); await expect(form).toHaveCount(0); };
    server.loseCommit = 'after';
    await add('child', 'Boris Starý', 'Gita Stará');
    await expect(waiting).toBeVisible();
    await settled(one);
    const added = base.replace('Emil', 'Emil, Gita') + ' Gita';
    expect(await tree()).toBe(added);
    // It did not arrive, and nobody changed anything.
    server.loseCommit = 'before';
    await rename('Cyril Starý', 'Cyprián');
    await settled(one);
    expect(await tree()).toBe(added.replaceAll('Cyril', 'Cyprián'));
    // Someone changed the same person since: nobody can tell who was last.
    await load(two, archive.stored);
    server.loseCommit = 'after';
    await rename('Cyprián Starý', 'Cecil');
    await expect(waiting).toBeVisible();
    await load(two, archive.stored);
    await act(two, 'change', 'c', { firstName: 'Cyril' });
    await expect(lost).toContainText('First name: Cecil', { timeout: 20_000 });
    expect(await tree()).toBe(added);
    await lost.getByRole('button', { name: 'Dismiss', exact: true }).click();
    // Added, but the answer was lost, and removed elsewhere before this page asked again.
    server.loseCommit = 'after';
    await add('child', 'Boris Starý', 'Hugo Starý');
    await expect(waiting).toBeVisible();
    await load(two, archive.stored);
    const hugo = (await archive.stored()).tree.people.find(person => person.name === 'Hugo Starý').id;
    await act(two, 'remove', hugo);
    await expect(lost).toContainText('Added: Hugo Starý', { timeout: 20_000 });
    expect(await tree()).toBe(added);
  });

  test('a slow connection never says that the archive does not answer, but a save without an answer does', async () => {
    const { one, server, edit, form, save, waiting, tree } = archive;
    await one.evaluate(() => { window.notices = 0; new MutationObserver(() => { if (document.body.innerText.includes('Not saved yet')) window.notices++; }).observe(document.body, { subtree: true, childList: true }); });
    server.delay = 1500;
    await edit('Cyril Starý');
    await form.getByRole('textbox', { name: 'First name', exact: true }).fill('Cyprián'); // reads the photos and documents as well
    await save();
    await expect(form).toHaveCount(0, { timeout: 30_000 });
    expect(await tree()).toBe(base.replaceAll('Cyril', 'Cyprián'));
    expect(await one.evaluate(() => window.notices)).toBe(0);
    server.delay = 12_000;
    await edit('Cyprián Starý');
    await form.getByRole('textbox', { name: 'Location 1', exact: true }).fill('Žilina');
    await save();
    await expect(waiting).toBeVisible({ timeout: 6000 });
    await expect(form).toHaveCount(0);
    server.delay = 0;
    await settled(one);
    await expect(waiting).toHaveCount(0);
    expect((await archive.stored()).tree.people.find(person => person.id === 'c').locations).toEqual(['Žilina']);
  });

  test('an edit that is refused for good says so in its dialog, and changes nothing', async () => {
    const { one, server, add, card, tree, stored } = archive;
    const before = await stored();
    server.refuse = () => true;
    await add('child', 'Boris Starý', 'Gita Stará');
    const dialog = one.getByRole('dialog', { name: 'Add child', exact: true });
    await expect(dialog.getByRole('alert')).toContainText('could not be saved');
    expect(await stored()).toEqual(before);
    server.refuse = null;
    await dialog.locator('input').first().fill('Gita Stará');
    await dialog.locator('input').first().press('Enter');
    await expect(card('Gita Stará')).toBeVisible();
    expect(await tree()).toBe(`${base.replace('Emil', 'Emil, Gita')} Gita`);
  });

  test('nothing is sent for someone who signed in since', async () => {
    const { two, server, stored, servers } = archive;
    const before = await stored();
    // As the app does when it opens.
    await two.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts');
      await (await import('/services/firebaseApp.ts')).currentFirebaseUser(storageService.cloudConfig());
    });
    await load(two, stored);
    await signIn(two, 'olga');
    expect(await attempt(two, 'change', 'b', { firstName: 'Bruno' })).toBe('The archive did not answer.');
    expect(await attempt(two, 'suggestion', ['s1'], true)).toBe('The archive did not answer.');
    expect(await stored()).toEqual(before);
    expect([...server.commits, ...servers[1].commits]).toEqual([]);
  });

  test('suggestions: one dealt with elsewhere is not applied, and one added meanwhile stays', async () => {
    const { one, two, data, tree, stored } = archive;
    await one.getByRole('button', { name: 'Suggestions: 2', exact: true }).click();
    const dialog = one.getByRole('dialog').filter({ hasText: 'Filip Starý' });
    await act(two, 'suggestion', ['s2'], false);
    data[PROJECT].archive.treeSuggestions.suggestions.push({ ...SUGGESTIONS[1], id: 's3', name: 'Gita Stará', newPersonId: 'n3' });
    await dialog.getByRole('button', { name: /^Confirm: .*Filip/ }).click();
    const all = one.getByRole('dialog');
    await expect(all.getByRole('alert')).toContainText('already confirmed or dismissed');
    await expect(all.getByText(/Gita Stará/).first()).toBeVisible();
    await expect(all.getByText(/Filip/)).toHaveCount(0);
    expect(await tree()).toBe(base);
    await all.getByRole('button', { name: /^Confirm: .*Gita/ }).click();
    await expect.poll(tree).toBe(`${base.replace('Emil', 'Emil, Gita')} Gita`);
    expect((await stored()).suggestions.map(item => item.id)).toEqual(['s1']);
  });

  test('a tree that someone else started meanwhile is shown, with the reason', async () => {
    const { one, two, tree } = archive;
    await archive.fill({ tree: { rootId: null, people: [], families: [] } });
    await one.reload();
    await openTree(one);
    await one.locator('.ft-start-picker input').first().waitFor(); // it has read the empty tree
    await load(two, archive.stored);
    await act(two, 'add', 'Gita Stará', { type: 'self' });
    await one.locator('.ft-start-picker input').first().fill('Hugo Starý');
    await one.locator('.ft-start-picker input').first().press('Enter');
    const notice = one.getByRole('alert').filter({ hasText: 'already started on another device' });
    await expect(notice).toBeVisible();
    await expect(archive.card('Gita Stará')).toBeVisible();
    expect(await tree()).toBe('Gita*');
    await notice.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(notice).toHaveCount(0);
  });
});
