import { test, expect } from '@playwright/test';
import { archive, openCloudApp, photo as cloudPhoto } from './cloud-app.mjs';

// Several scans in one photo. Here a mistake could cost a picture, so every test looks at the bytes that are stored.
const KINDS = ['browser', 'folder', 'cloud'];
const SAME = { similarity: 0.9, outer: 'first', frame: { x: 0, y: 0, width: 100, height: 100 } };
/** The second scan shows more: the first one lies in its middle, half as wide and high. */
const WIDER = { similarity: 0.9, outer: 'second', frame: { x: 25, y: 25, width: 50, height: 50 } };
const NARROWER = { ...WIDER, outer: 'first' };
const link = path => `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(path)}?alt=media&token=token`;
const tag = (id, name, x, y, more = {}) => ({ id, name, x, y, ...more });

/** Two copies of one print: the first is larger, the second has an enhanced version. `color` tells their pictures apart. */
const pair = (n = '', first = {}, second = {}) => ({
  [`a${n}`]: { fileName: 'a.tif', description: 'Garden', people: ['Anna'], faceTags: [tag('t1', 'Anna', 50, 50)], uploadDate: 5, ...first },
  [`b${n}`]: { fileName: 'b.tif', dateOfPhoto: '1950', people: ['Boris'], faceTags: [tag('t2', 'Boris', 80, 20)], uploadDate: 3, needsRescan: true, enhanced: true, ...second },
});

/** Opens an archive of this kind with these photos in it, and puts what the tests need on the page. */
const open = async (page, kind, photos) => {
  let server, stored;
  if (kind === 'cloud') {
    const records = Object.fromEntries(Object.entries(photos).map(([id, { enhanced, notes, fileDetails, ...details }]) => [id, cloudPhoto(id, { notes: undefined, originalUrl: link(`photos/${id}/original`), ...(enhanced ? { restoredUrl: link(`photos/${id}/restored`), thumbnailSource: 'restored' } : {}), ...details })]));
    const notes = Object.fromEntries(Object.entries(photos).flatMap(([id, item]) => item.notes === undefined ? [] : [[id, { notes: item.notes }]]));
    const details = Object.fromEntries(Object.entries(photos).flatMap(([id, item]) => item.fileDetails ? [[id, { scans: item.fileDetails }]] : []));
    ({ server, records: stored } = await openCloudApp(page, { data: JSON.parse(JSON.stringify(archive({ photos: records, photoNotes: notes, ...(Object.keys(details).length ? { photoFiles: details } : {}) }))) }));
  } else await page.goto('/');
  const pictures = await page.evaluate(async ({ kind, photos }) => {
    const { storageService } = await import('/services/storageService.ts');
    if (kind === 'folder') {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('scan-archive', { create: true });
      window.showDirectoryPicker = async () => folder;
      storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
      if (!await storageService.connectFileSystem()) throw new Error('Test archive unavailable');
    }
    const picture = (text, width = 80, height = 60) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, width, height); context.fillStyle = '#a02020'; context.fillText(text, 5, 30);
      return canvas.toDataURL();
    };
    const pictures = Object.fromEntries(Object.entries(photos).map(([id, { enhanced }]) => [id, { original: picture(id), ...(enhanced ? { restored: picture(`${id} +`) } : {}) }]));
    if (kind !== 'cloud') {
      for (const [id, { enhanced, ...details }] of Object.entries(photos)) await storageService.adapter.savePhoto({
        id, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false, originalRevision: 'legacy-v1', thumbnailUrl: pictures[id].original, thumbnailSource: enhanced ? 'restored' : 'original', ...details,
        originalUrl: pictures[id].original, ...(enhanced ? { restoredUrl: pictures[id].restored } : {}) });
      await storageService.loadPhotos();
    }
    /** The bytes at a stored address, as a data URL; null when there is no picture. */
    const bytes = async stored => {
      if (!stored) return undefined;
      try {
        const response = await fetch(await storageService.adapter.scanAddress(stored));
        if (!response.ok) return null;
        const blob = await response.blob();
        return await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob); });
      } catch { return null; }
    };
    Object.assign(window, {
      picture, storage: storageService, archiveKey: storageService.archiveKey(),
      /** What the page has of a photo. */
      shown: id => storageService.thumbnailCache(storageService.adapter).get(id)?.photo,
      /** Everything as it is stored now, with the bytes in place of the addresses. */
      look: async () => {
        const photos = await storageService.loadPhotos();
        const scan = async ({ id, originalUrl, restoredUrl, ...rest }) => ({ id, ...rest, original: await bytes(originalUrl), ...(restoredUrl ? { restored: await bytes(restoredUrl) } : {}) });
        return Object.fromEntries(await Promise.all(photos.map(async ({ otherScans, thumbnailUrl, ...photo }) => [photo.id, { ...await scan(photo), preview: Boolean(await bytes(thumbnailUrl)), ...(otherScans ? { otherScans: await Promise.all(otherScans.map(scan)) } : {}) }])));
      },
      /** Saves something in a photo as another device would: this page does not notice. `files`: what is typed in the file details, by scan. */
      elsewhere: async (id, details, files) => {
        const { adapter } = storageService, known = await adapter.loadPhoto(shown(id));
        const typed = Object.fromEntries(Object.entries(files || {}).map(([scan, fields]) => [scan, { ...known.fileDetails?.[scan], ...fields }]));
        await adapter.savePhoto({ ...known, ...details, ...(files ? { fileDetails: { ...known.fileDetails, ...typed } } : {}) }, false, known);
      },
      /** Makes one step fail once: before it does anything, or after it is done, as when only the answer is lost. Steps that only read, and the first `skip` ones, go on. */
      failOnce: (step, when, skip = 0) => {
        const { adapter } = storageService, original = adapter[step];
        adapter[step] = async (...args) => {
          let writes = step !== 'saveResult';
          if (writes && skip-- > 0) return original.apply(adapter, args);
          if (writes && when === 'before') { adapter[step] = original; throw new Error('Test failure'); }
          if (!writes) { const decide = args[2]; args[2] = (record, images) => { const next = decide(record, images); writes = next !== record; if (writes && when === 'before') throw new Error('Test failure'); return next; }; }
          try { const result = await original.apply(adapter, args); if (writes) throw new Error('Test failure'); return result; }
          finally { if (writes) adapter[step] = original; }
        };
      },
      outcome: work => work().then(() => 'done', error => error.constructor.name === 'Error' ? error.message : error.constructor.name),
    });
    return pictures;
  }, { kind, photos });
  if (server) for (const [id, images] of Object.entries(pictures)) for (const [name, url] of Object.entries(images)) {
    server.files.add(`photos/${id}/${name}`);
    server.contents.set(`photos/${id}/${name}`, { type: 'image/png', body: Buffer.from(url.split(',')[1], 'base64') });
  }
  return { server, pictures, records: stored };
};
const look = page => page.evaluate(() => window.look());
const NO_CHOICES = { fields: {}, faces: {} };
/** Joins what the page shows of the two photos. Returns 'done' or what went wrong. */
const join = (page, kept, removed, { match = SAME, choices = NO_CHOICES } = {}) => page.evaluate(({ kept, removed, match, choices }) => {
  window.kept = window.kept || 0;
  return outcome(() => storage.joinPhotos(archiveKey, shown(kept), shown(removed), match, choices, async () => { window.kept++; }));
}, { kept, removed, match, choices });
const files = async (page, kind, server) => kind === 'cloud' ? [...server.files].sort() : kind === 'browser' ? [] : page.evaluate(async () => {
  const names = []; for await (const name of storage.adapter.imagesHandle.keys()) names.push(name); return names.sort();
});
const allPictures = photos => Object.values(photos).flatMap(photo => [photo, ...photo.otherScans || []]).flatMap(({ original, restored }) => [original, ...(restored === undefined ? [] : [restored])]);

/** Joins `b` into `a` up to the deletion, and gives the joined scan another enhanced version there. Returns that. */
const enhanceJoinedScan = async page => {
  const enhanced = await page.evaluate(async match => {
    failOnce('deletePhoto', 'before');
    await outcome(() => storage.joinPhotos(archiveKey, shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {}));
    const enhanced = picture('enhanced');
    await storage.showScan(archiveKey, shown('a'), 'b-legacy-v1', match);
    await storage.saveAiResult(archiveKey, 'a', enhanced, (stored, images) => ({ ...stored, ...images }));
    await storage.loadPhotos();
    await storage.showScan(archiveKey, shown('a'), 'a-legacy-v1', match);
    return enhanced;
  }, SAME);
  await look(page);
  return enhanced;
};
const isFile = (url, name) => url.hostname === 'firebasestorage.googleapis.com' && url.searchParams.get('alt') === 'media' && decodeURIComponent(url.pathname.split('/o/')[1]) === name;
/** The stored name of a picture: its path in the cloud, its file in a folder. */
const nameOf = (page, id, field, scan) => page.evaluate(async ({ id, field, scan }) => {
  let stored; await storage.adapter.saveResult(id, {}, record => stored = record);
  const address = (scan === undefined ? stored : stored.otherScans[scan])[field];
  return address.startsWith('http') ? decodeURIComponent(new URL(address).pathname.split('/o/')[1]) : address.split('/').pop();
}, { id, field, scan });
/** Reading this picture fails for a passing reason while `work` runs: once, after it was read `after` times, or always. Returns what `work` does and whether it failed. */
const briefly = async (page, kind, name, { after = 0, always = false }, work) => {
  let reads = 0, failed = false;
  const fails = () => { const now = reads++ >= after && (always || !failed); failed ||= now; return now; };
  if (kind === 'cloud') {
    const url = url => isFile(url, name);
    await page.route(url, route => fails() ? route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'Busy' }) : route.fallback());
    const result = await work();
    await page.unroute(url);
    return { result, failed };
  }
  await page.evaluate(({ name, after, always }) => {
    const { imagesHandle } = storage.adapter, original = imagesHandle.getFileHandle;
    let reads = 0;
    window.locked = { failed: false, end: () => { imagesHandle.getFileHandle = original; } };
    imagesHandle.getFileHandle = async (file, options) => {
      if (file === name && reads++ >= after && (always || !locked.failed)) { locked.failed = true; throw new DOMException('Locked', after ? 'NotAllowedError' : 'NotReadableError'); }
      return original.call(imagesHandle, file, options);
    };
  }, { name, after, always });
  const result = await work();
  return { result, failed: await page.evaluate(() => { locked.end(); return locked.failed; }) };
};

for (const kind of ['folder', 'cloud']) {
  test(`a picture that cannot be read just now is not taken for a bad copy (${kind})`, async ({ page }) => {
    const { server, pictures } = await open(page, kind, pair());
    if (server) server.checksums = false; // or nothing would have to be read
    const enhanced = await enhanceJoinedScan(page), before = await look(page), name = await nameOf(page, 'a', 'restoredUrl', 0);
    // Whichever time it is read, up to the last one before anything is saved.
    for (const after of [0, 1]) {
      const { result, failed } = await briefly(page, kind, name, { after }, () => join(page, 'a', 'b'));
      expect([failed, result], `failed after ${after}`).toEqual([true, 'PictureUnavailable']);
      expect(await look(page)).toEqual(before);
    }
    expect(await join(page, 'a', 'b')).toBe('done');
    const { a, ...others } = await look(page);
    expect(others).toEqual({});
    expect(a.otherScans.map(({ original, restored }) => [original, restored])).toEqual(expect.arrayContaining([[pictures.b.original, enhanced], [pictures.b.original, pictures.b.restored]]));
    expect(a.otherScans).toHaveLength(2);
  });

  test(`a copy that is gone is made again (${kind})`, async ({ page }) => {
    const { server, pictures } = await open(page, kind, pair());
    await page.evaluate(match => { failOnce('deletePhoto', 'before'); return outcome(() => storage.joinPhotos(archiveKey, shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {})); }, SAME);
    const name = await nameOf(page, 'a', 'restoredUrl', 0);
    if (server) server.files.delete(name); else await page.evaluate(name => storage.adapter.imagesHandle.removeEntry(name), name);
    await look(page);
    expect(await join(page, 'a', 'b')).toBe('done');
    const { a, b } = await look(page);
    expect(b).toBeUndefined();
    expect(a.otherScans).toEqual([expect.objectContaining({ id: 'b-legacy-v1', original: pictures.b.original, restored: pictures.b.restored })]);
  });

  test(`nobody is asked to go on without a scan that cannot be read just now (${kind})`, async ({ page }) => {
    await open(page, kind, pair());
    const before = await look(page), name = await nameOf(page, 'a', 'originalUrl');
    for (const options of [undefined, { keepUnreadable: true }]) {
      const { result, failed } = await briefly(page, kind, name, { always: true }, () => page.evaluate(({ options, match }) => outcome(() => storage.addScan(archiveKey, shown('a'), { dataUrl: picture('better'), fileName: 'better.tif' }, match, options)), { options, match: SAME }));
      expect([failed, result]).toEqual([true, 'PictureUnavailable']);
      expect(await look(page)).toEqual(before);
    }
  });
}

/** The pictures that this device reads whole or sends while `work` runs. */
const transfers = async (page, work) => {
  const seen = [], note = request => { const url = new URL(request.url()); if (url.hostname === 'firebasestorage.googleapis.com' && (request.method() === 'POST' || url.searchParams.get('alt') === 'media')) seen.push(`${request.method()} ${url.searchParams.get('name') || decodeURIComponent(url.pathname.split('/o/')[1])}`); };
  page.on('request', note);
  const result = await work();
  page.off('request', note);
  return { result, seen };
};
test.describe('the cloud copies the scans itself', () => {
  test('also the enhanced version, and both are compared by their checksums', async ({ page }) => {
    const { server, pictures } = await open(page, 'cloud', pair());
    server.copies = [];
    const { result, seen } = await transfers(page, () => join(page, 'a', 'b'));
    expect(result).toBe('done');
    expect(server.copies).toEqual([{ photoId: 'a', original: 'photos/b/original', restored: 'photos/b/restored' }]);
    // Only beginnings are read: for the size, and to see that the links of the copies open.
    expect(seen.filter(item => !item.startsWith('GET photos/a/original-scan-'))).toEqual(['GET photos/b/original']);
    const { a, b } = await look(page);
    expect(b).toBeUndefined();
    expect(a.otherScans).toEqual([expect.objectContaining({ id: 'b-legacy-v1', width: 80, height: 60, original: pictures.b.original, restored: pictures.b.restored })]);
    expect([...server.files].filter(name => name.startsWith('photos/b/'))).toEqual([]);
  });

  test('a copy that is not the same does not replace the other photo', async ({ page }) => {
    const { server, pictures } = await open(page, 'cloud', pair());
    server.copies = [];
    await page.evaluate(() => { const { adapter } = storage, copy = adapter.storeScan; adapter.storeScan = async (...args) => { adapter.storeScan = copy; window.made = await copy.apply(adapter, args); return window.made; }; failOnce('deletePhoto', 'before'); });
    expect(await join(page, 'a', 'b')).toBe('Test failure');
    const name = decodeURIComponent(new URL(await page.evaluate(() => made.restoredUrl)).pathname.split('/o/')[1]);
    server.contents.set(name, { type: 'image/png', body: server.contents.get(name).body.subarray(0, 90) });
    await look(page);
    expect(await join(page, 'a', 'b')).toBe('done'); // copied again
    expect(server.copies).toHaveLength(2);
    const { a } = await look(page);
    expect(a.otherScans).toEqual([expect.objectContaining({ original: pictures.b.original, restored: pictures.b.restored })]);
  });

  test('the other photo stays when the copies are there but their links do not open', async ({ page }) => {
    const { server, pictures } = await open(page, 'cloud', pair());
    server.copies = [];
    let ended = '-restored'; // the link of this copy has ended, as when somebody was removed from the archive meanwhile
    await page.route(url => url.hostname === 'firebasestorage.googleapis.com' && url.searchParams.get('alt') === 'media' && /original-scan-/.test(url.pathname) && decodeURIComponent(url.pathname).endsWith('-restored') === Boolean(ended) && ended !== null,
      route => route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, body: '' }));
    for (ended of ['-restored', '']) expect(await join(page, 'a', 'b')).toBe('PictureUnavailable');
    ended = null;
    expect((await look(page)).b).toMatchObject({ original: pictures.b.original, restored: pictures.b.restored });
    expect(await join(page, 'a', 'b')).toBe('done');
  });

  test('a lost picture stops the join, and nothing changes', async ({ page }) => {
    const { server } = await open(page, 'cloud', pair());
    server.copies = [];
    server.files.delete('photos/b/restored');
    const before = await look(page);
    expect(await join(page, 'a', 'b')).toBe('PictureLost');
    expect(await look(page)).toEqual(before);
  });

  test('without the function, or without checksums, this device does it', async ({ page }) => {
    const { server, pictures } = await open(page, 'cloud', { ...pair(), ...pair(1) });
    for (const [n, checksums] of [['', true], ['1', false]]) {
      server.checksums = checksums;
      const { result, seen } = await transfers(page, () => join(page, `a${n}`, `b${n}`));
      expect(result).toBe('done');
      expect(seen.filter(item => item.startsWith('POST'))).toHaveLength(2);
      expect((await look(page))[`a${n}`].otherScans).toEqual([expect.objectContaining({ original: pictures[`b${n}`].original, restored: pictures[`b${n}`].restored })]);
    }
  });
});

for (const kind of KINDS) {
  test(`joining keeps both scans and removes the other photo (${kind})`, async ({ page }) => {
    const { server, pictures } = await open(page, kind, pair());
    expect(await join(page, 'a', 'b')).toBe('done');
    expect(await page.evaluate(() => window.kept)).toBe(1);
    // What the page got shows the same as what is stored.
    expect(await page.evaluate(() => [shown('a').otherScans.length, shown('a').mergedIds, shown('b')])).toEqual([1, ['b'], undefined]);
    const photos = await look(page);
    expect(Object.keys(photos)).toEqual(['a']);
    expect(photos.a).toMatchObject({ fileName: 'a.tif', original: pictures.a.original, description: 'Garden', dateOfPhoto: '1950', people: ['Anna', 'Boris'], uploadDate: 3, mergedIds: ['b'], preview: true });
    expect(photos.a).not.toHaveProperty('restored');
    expect(photos.a).not.toHaveProperty('needsRescan');
    expect(photos.a.faceTags.map(({ name }) => name)).toEqual(['Anna', 'Boris']);
    expect(photos.a.otherScans).toEqual([{ id: 'b-legacy-v1', fileName: 'b.tif', width: 80, height: 60, needsRescan: true, original: pictures.b.original, restored: pictures.b.restored }]);
    if (server) {
      expect([...server.files].filter(name => name.startsWith('photos/b/'))).toEqual([]);
      expect([...server.files].filter(name => name.startsWith('photos/a/original-scan-'))).toHaveLength(2);
    }
  });

  test(`it can fail after every step (${kind})`, async ({ page }) => {
    const steps = ['storeScan', 'saveResult', ...(kind === 'cloud' ? ['savePhoto'] : []), 'onKept', 'deletePhoto'].flatMap(step => ['before', 'after'].map(when => ({ step, when })));
    const notes = [{ notes: 'Album 3' }, { notes: 'Attic' }];
    const { pictures } = await open(page, kind, Object.assign(pair('', ...notes), ...steps.map((_, n) => pair(n, ...notes))));
    const result = ({ id, originalRevision, ...photo }, n) => JSON.parse(JSON.stringify(photo).replaceAll(`"b${n}`, '"b'));
    expect(await join(page, 'a', 'b')).toBe('done');
    const undisturbed = result((await look(page)).a, '');
    const without = (photo, n) => ({ ...photo, original: undefined, otherScans: photo.otherScans.map(scan => ({ ...scan, original: scan.original === pictures[`b${n}`].original, restored: scan.restored === pictures[`b${n}`].restored })) });
    for (const [n, { step, when }] of steps.entries()) {
      const name = `${step} failed ${when}`, [a, b] = [`a${n}`, `b${n}`];
      expect(await page.evaluate(async ({ a, b, step, when, match }) => {
        window.before = { [a]: shown(a), [b]: shown(b) };
        let failing = step === 'onKept';
        if (!failing) failOnce(step, when);
        return outcome(() => storage.joinPhotos(archiveKey, shown(a), shown(b), match, { fields: {}, faces: {} }, async () => { if (failing) throw new Error('Test failure'); }));
      }, { a, b, step, when, match: SAME }), name).toBe('Test failure');
      const between = await look(page), present = Object.fromEntries([a, b].filter(id => between[id]).map(id => [id, between[id]]));
      // No picture is lost, and every photo that is there is complete.
      expect(allPictures(present), name).not.toContain(null);
      expect(allPictures(present), name).toEqual(expect.arrayContaining([pictures[a].original, pictures[b].original, pictures[b].restored]));
      expect(present[a], name).toBeTruthy();
      if (step !== 'deletePhoto' || when === 'before') expect(present[b], name).toBeTruthy();
      // Again, with what the page showed then or, every other time, what a reloaded page shows.
      expect(await page.evaluate(({ a, b, reloaded, match }) => outcome(() => storage.joinPhotos(archiveKey, reloaded ? shown(a) : before[a], reloaded && shown(b) || before[b], match, { fields: {}, faces: {} }, async () => {})),
        { a, b, reloaded: when === 'after', match: SAME }), name).toBe('done');
      const after = await look(page);
      expect(after[b], name).toBeUndefined();
      expect(without(result(after[a], n), n), name).toEqual(without({ ...undisturbed, otherScans: undisturbed.otherScans.map(scan => ({ ...scan, original: pictures[`b${n}`].original, restored: pictures[`b${n}`].restored })) }, n));
    }
  });

  test(`a photo changed elsewhere stops it (${kind})`, async ({ page }) => {
    const { server } = await open(page, kind, { ...pair(), ...pair(1), ...pair(2), ...pair(3), ...pair(4) });
    const [before, filesBefore] = [await look(page), await files(page, kind, server)];
    await page.evaluate(async () => { await elsewhere('a', { location: 'Nitra' }); await elsewhere('b1', { people: ['Boris', 'Cyril'] }); });
    // The page still shows what it had; look() would load the photos again.
    expect(await join(page, 'a', 'b')).toBe('PhotoChangedElsewhere');
    expect(await join(page, 'a1', 'b1')).toBe('PhotoChangedElsewhere');
    expect(await files(page, kind, server)).toEqual(filesBefore);
    // While the pictures are copied, and while the portraits are changed.
    for (const id of ['a2', 'b4']) expect(await page.evaluate(({ id, match }) => {
      const n = id.slice(1);
      const { adapter } = storage, copy = adapter.storeScan;
      adapter.storeScan = async (...args) => { const result = await copy.apply(adapter, args); await elsewhere(id, { location: `Nitra ${id}` }); return result; };
      return outcome(() => storage.joinPhotos(archiveKey, shown(`a${n}`), shown(`b${n}`), match, { fields: {}, faces: {} }, async () => {})).finally(() => { adapter.storeScan = copy; });
    }, { id, match: SAME })).toBe('PhotoChangedElsewhere');
    expect(await page.evaluate(match => outcome(() => storage.joinPhotos(archiveKey, shown('a3'), shown('b3'), match, { fields: {}, faces: {} }, () => elsewhere('b3', { location: 'Nitra' }))), SAME)).toBe('PhotoChangedElsewhere');
    const after = await look(page);
    expect(after).toMatchObject({ ...before, a: { ...before.a, location: 'Nitra' }, b1: { ...before.b1, people: ['Boris', 'Cyril'] }, a2: { ...before.a2, location: 'Nitra a2' }, b4: { ...before.b4, location: 'Nitra b4' },
      a3: { id: 'a3', people: ['Anna', 'Boris'], original: before.a3.original }, b3: { ...before.b3, location: 'Nitra' } });
    for (const id of ['a', 'a1', 'a2', 'a4']) expect(after[id]).not.toHaveProperty('mergedIds');
    // It is joined anew, not only finished, so the change comes along.
    expect(after.a3.mergedIds ?? []).toEqual([]);
    expect(await join(page, 'a3', 'b3')).toBe('done');
    const { a3, b3 } = await look(page);
    expect(b3).toBeUndefined();
    expect(a3).toMatchObject({ location: 'Nitra', people: ['Anna', 'Boris'], mergedIds: ['b3'], otherScans: [{ fileName: 'b.tif' }] });
    expect(a3.otherScans).toHaveLength(1);
    expect(a3.faceTags).toHaveLength(2);
  });

  test(`a detail the other photo got after an interrupted join is not deleted with it (${kind})`, async ({ page }) => {
    await open(page, kind, pair());
    await page.evaluate(match => { failOnce('deletePhoto', 'before'); return outcome(() => storage.joinPhotos(archiveKey, shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {})); }, SAME);
    await page.evaluate(() => elsewhere('b', { people: ['Boris', 'Cyril'] }));
    await look(page);
    expect(await join(page, 'a', 'b')).toBe('PhotoChangedElsewhere');
    expect(Object.keys(await look(page)).sort()).toEqual(['a', 'b']);
    expect(await join(page, 'a', 'b')).toBe('done');
    const { a, b } = await look(page);
    expect(b).toBeUndefined();
    expect(a).toMatchObject({ people: ['Anna', 'Boris', 'Cyril'], mergedIds: ['b'] });
    expect(a.otherScans).toHaveLength(1);
  });

  test(`everything the other photo got after an interrupted join is asked or joined (${kind})`, async ({ page }) => {
    const about = { dateOfPhoto: '1950', location: 'Nitra' };
    await open(page, kind, { ...pair('', about, about), ...pair(1, about, about), ...pair(2, about, about), ...pair(3, about, about), ...pair(4, about, about), ...pair(5, about, about) });
    const later = [
      ['', { notes: 'Attic', dateOfPhoto: '1950-05-01' }, { notes: 'Attic', dateOfPhoto: '1950-05-01' }, ['dateOfPhoto']],
      [1, { location: 'Trnava', description: 'A picnic' }, { location: 'Nitra', description: 'Garden\n\nA picnic' }, ['location', 'description']],
      [2, { rejectedFaces: [{ x: 10, y: 10, name: 'Cyril' }] }, { rejectedFaces: [{ x: 10, y: 10, name: 'Cyril' }] }, []],
      [3, { faceTags: [tag('t2', 'Boris', 30, 20)] }, { faceTags: [tag('t1', 'Anna', 50, 50), tag('t2', 'Boris', 80, 20), tag('t2-b3', 'Boris', 30, 20)] }, []],
      [4, { mergedIds: ['older'], tags: ['garden'] }, { mergedIds: ['older', 'b4'], tags: ['garden'] }, []],
      [5, { needsRescan: false }, { otherScans: [expect.objectContaining({ needsRescan: false })] }, null], // nothing to ask
    ];
    for (const [n, details] of later) await page.evaluate(async ({ n, details, match }) => {
      failOnce('deletePhoto', 'before');
      await outcome(() => storage.joinPhotos(archiveKey, shown(`a${n}`), shown(`b${n}`), match, { fields: {}, faces: {} }, async () => {}));
      await elsewhere(`b${n}`, details);
    }, { n, details, match: SAME });
    await look(page);
    for (const [n, , , asked] of later) {
      if (asked) {
        expect(await join(page, `a${n}`, `b${n}`), `pair ${n}`).toBe('PhotoChangedElsewhere');
        expect(await page.evaluate(async ({ n, match }) => (await import('/utils/joinPhotos.ts')).joinQuestions(shown(`a${n}`), shown(`b${n}`), match).fields, { n, match: SAME })).toEqual(asked);
      }
      expect(await join(page, `a${n}`, `b${n}`), `pair ${n}`).toBe('done');
    }
    const photos = await look(page);
    for (const [n, , result] of later) {
      expect(photos[`a${n}`], `pair ${n}`).toMatchObject(result);
      expect(photos[`b${n}`]).toBeUndefined();
      expect(photos[`a${n}`].otherScans).toHaveLength(1);
    }
  });

  test(`a scan marked for rescanning after an interrupted join keeps the mark, also when another one is shown then (${kind})`, async ({ page }) => {
    await open(page, kind, pair('', {}, { needsRescan: undefined }));
    await page.evaluate(match => { failOnce('deletePhoto', 'before'); return outcome(() => storage.joinPhotos(archiveKey, shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {})); }, SAME);
    await page.evaluate(() => elsewhere('b', { needsRescan: true }));
    await look(page);
    await page.evaluate(match => storage.addScan(archiveKey, shown('b'), { dataUrl: picture('better'), fileName: 'better.tif' }, match), SAME);
    expect(await join(page, 'a', 'b')).toBe('done');
    const { a, b } = await look(page);
    expect(b).toBeUndefined();
    expect(a).not.toHaveProperty('needsRescan');
    expect(a.otherScans.map(({ fileName, needsRescan }) => [fileName, needsRescan]).sort()).toEqual([['b.tif', true], ['better.tif', undefined]]);
  });

  test(`a change during the last comparison, or just before the deletion, is not deleted (${kind})`, async ({ page }) => {
    const { pictures } = await open(page, kind, { ...pair(), ...pair(1), ...pair(2) });
    const during = (n, step, id, details) => page.evaluate(({ n, step, id, details, match }) => {
      const { adapter } = storage, original = adapter[step];
      const arm = async () => { adapter[step] = async (...args) => { adapter[step] = original; const result = step !== 'deletePhoto' && await original.apply(adapter, args); await elsewhere(id, details); return result || original.apply(adapter, args); }; };
      return outcome(() => storage.joinPhotos(archiveKey, shown(`a${n}`), shown(`b${n}`), match, { fields: {}, faces: {} }, arm)).finally(() => { adapter[step] = original; });
    }, { n, step, id, details, match: SAME });
    // In the browser the pictures are in the record, so only reading it takes time. The cloud knows the checksums.
    expect(await during('', { browser: 'saveResult', folder: 'scanAddress', cloud: 'checksum' }[kind], 'b', { location: 'Nitra' })).toBe('PhotoChangedElsewhere');
    expect(await during(1, 'deletePhoto', 'b1', { location: 'Nitra', notes: 'Attic' })).toBe('PhotoChangedElsewhere');
    // The scan was taken out of the kept photo, so the other photo is the only one that has it.
    expect(await during(2, 'deletePhoto', 'a2', { otherScans: [] })).toBe('PhotoChangedElsewhere');
    let photos = await look(page);
    expect(photos).toMatchObject({ b: { location: 'Nitra', original: pictures.b.original }, b1: { location: 'Nitra', notes: 'Attic', original: pictures.b1.original }, b2: { original: pictures.b2.original, restored: pictures.b2.restored } });
    for (const n of ['', 1, 2]) expect(await join(page, `a${n}`, `b${n}`)).toBe('done');
    photos = await look(page);
    expect(Object.keys(photos).sort()).toEqual(['a', 'a1', 'a2']);
    expect(photos).toMatchObject({ a: { location: 'Nitra' }, a1: { location: 'Nitra', notes: 'Attic' }, a2: { otherScans: [{ original: pictures.b2.original, restored: pictures.b2.restored }] } });
  });

  test(`an enhanced version made in the kept photo after an interrupted join stays (${kind})`, async ({ page }) => {
    const { pictures } = await open(page, kind, pair());
    const enhanced = await enhanceJoinedScan(page);
    expect(await join(page, 'a', 'b')).toBe('done');
    const { a, ...others } = await look(page);
    expect(others).toEqual({});
    expect(a.original).toBe(pictures.a.original);
    expect(a.otherScans.map(({ original, restored }) => [original, restored])).toEqual(expect.arrayContaining([[pictures.b.original, enhanced], [pictures.b.original, pictures.b.restored]]));
    expect(a.otherScans).toHaveLength(2);
    expect(new Set(a.otherScans.map(({ id }) => id)).size).toBe(2);
  });

  if (kind === 'browser') test('another scan can be shown although the present one is no proper address', async ({ page }) => {
    await open(page, kind, { a: { fileName: 'a.tif', description: 'Garden' } });
    await page.evaluate(async () => { await storage.adapter.saveResult('a', {}, stored => ({ ...stored, originalUrl: 'data:image/png;base64,*' })); await storage.loadPhotos(); });
    expect(await page.evaluate(match => outcome(() => storage.addScan(archiveKey, shown('a'), { dataUrl: picture('better'), fileName: 'better.tif' }, match, { keepUnreadable: true })), SAME)).toBe('done');
  });

  test(`another scan can be shown although the present one cannot be read, if the caller says so (${kind})`, async ({ page }) => {
    const { server } = await open(page, kind, { a: { fileName: 'a.tif', description: 'Garden' } });
    if (kind === 'cloud') server.files.delete('photos/a/original');
    const lost = await page.evaluate(async kind => {
      const { adapter } = storage;
      if (kind === 'folder') await adapter.imagesHandle.removeEntry('a_original.png');
      if (kind === 'browser') await adapter.saveResult('a', {}, stored => ({ ...stored, originalUrl: 'data:image/png;base64,bm90IGFuIGltYWdl' }));
      await storage.loadPhotos();
      let stored; await adapter.saveResult('a', {}, record => stored = record);
      return stored.originalUrl;
    }, kind);
    const add = options => page.evaluate(({ options, match }) => outcome(() => storage.addScan(archiveKey, shown('a'), { dataUrl: window.better ??= picture('better'), fileName: 'better.tif' }, match, options)), { options, match: SAME });
    expect(await add()).toBe('ScanUnreadable');
    expect((await look(page)).a).not.toHaveProperty('otherScans');
    expect(await add({ keepUnreadable: true })).toBe('done');
    const { a } = await look(page);
    expect(a).toMatchObject({ fileName: 'better.tif', original: await page.evaluate(() => better), description: 'Garden', otherScans: [{ id: 'a-legacy-v1', fileName: 'a.tif' }] });
    expect(a.otherScans[0]).not.toHaveProperty('width');
    expect(await page.evaluate(() => shown('a').otherScans[0].originalUrl)).toBe(lost);
    // It cannot be shown or made a photo of its own, and trying changes nothing.
    expect(await page.evaluate(match => outcome(() => storage.showScan(archiveKey, shown('a'), 'a-legacy-v1', match, { keepUnreadable: true })), SAME)).not.toBe('done');
    expect(await page.evaluate(match => outcome(() => storage.separateScan(archiveKey, shown('a'), 'a-legacy-v1', 'own', match)), SAME)).not.toBe('done');
    expect(await look(page)).toEqual({ a });
  });

  test(`the details of an added scan are kept under its name, and a failure there does not undo the scan (${kind})`, async ({ page }) => {
    const old = { 'a-legacy-v1': { fileName: 'a.tif', back: 'To Eva' } };
    const { records } = await open(page, kind, { a: { ...pair().a, ...(kind === 'cloud' ? {} : { fileDetails: old }) } });
    const add = name => page.evaluate(async ({ name, match }) => {
      const photo = await storage.addScan(archiveKey, shown('a'), { dataUrl: picture(name), fileName: `${name}.jpg`, details: { fileName: `${name}.tif`, title: 'Lake' } }, match);
      return { revision: photo.originalRevision, details: photo.fileDetails, same: JSON.stringify(photo) === JSON.stringify(shown('a')) };
    }, { name, match: SAME });
    const first = await add('better'), details = { ...(kind === 'cloud' ? {} : old), [first.revision]: { fileName: 'better.tif', title: 'Lake' } };
    expect(first).toEqual({ revision: first.revision, details, same: true });
    expect((await look(page)).a).toMatchObject({ fileName: 'better.jpg', description: 'Garden', people: ['Anna'], fileDetails: details });
    if (records) { expect(records.photoFiles.a.scans).toEqual(details); expect(records.photos.a).not.toHaveProperty('fileDetails'); }

    await page.evaluate(() => failOnce('savePhoto', 'before'));
    expect((await add('third')).details).toEqual(details);
    const { a } = await look(page);
    expect(a).toMatchObject({ fileName: 'third.jpg', fileDetails: details });
    expect(a.otherScans).toHaveLength(2);
  });

  test(`add, show, separate, delete (${kind})`, async ({ page }) => {
    const index = { faceRecognition: { modelId: 'test', faces: [] } };
    const { server, pictures } = await open(page, kind, pair('', { enhanced: true, needsRescan: false, notes: 'Album 3', location: 'Nitra' }));
    await page.evaluate(async index => { await storage.saveFaceRecognition(shown('a'), index.faceRecognition); }, index);
    const added = await page.evaluate(async match => {
      window.better = picture('better', 120, 90);
      const photo = await storage.addScan(archiveKey, shown('a'), { dataUrl: better, fileName: 'better.tif', brokenOff: true }, match);
      return { photo, same: JSON.stringify(photo) === JSON.stringify(shown('a')), better };
    }, WIDER);
    expect(added.same).toBe(true);
    expect(added.photo).not.toHaveProperty('faceRecognition');
    let { a } = await look(page);
    expect(a).toMatchObject({ fileName: 'better.tif', original: added.better, needsRescan: true, description: 'Garden', people: ['Anna'], thumbnailSource: 'original', preview: true });
    for (const field of ['restored', 'restoredFrame', 'faceRecognition']) expect(a).not.toHaveProperty(field);
    expect(a.faceTags).toEqual([tag('t1', 'Anna', 50, 50)]);
    expect(a.originalRevision).toMatch(/^[\da-f-]{36}$/);
    expect(a.otherScans).toEqual([{ id: 'a-legacy-v1', fileName: 'a.tif', width: 80, height: 60, needsRescan: false, original: pictures.a.original, restored: pictures.a.restored }]);
    if (server) expect(await page.evaluate(async () => Object.keys(Object.fromEntries(await storage.adapter.loadPhotoIndexes()).a ?? {}))).toEqual([]);

    // A position that is not in the middle, there and back.
    await page.evaluate(() => elsewhere('a', { faceTags: [{ id: 't1', name: 'Anna', x: 30, y: 40 }] }));
    await look(page);
    await page.evaluate(match => storage.showScan(archiveKey, shown('a'), 'a-legacy-v1', match), NARROWER);
    ({ a } = await look(page));
    expect(a).toMatchObject({ fileName: 'a.tif', original: pictures.a.original, restored: pictures.a.restored, needsRescan: false, thumbnailSource: 'restored', preview: true, faceTags: [{ name: 'Anna' }] });
    expect(a.faceTags[0].x).toBeCloseTo(10); expect(a.faceTags[0].y).toBeCloseTo(30);
    expect(a.otherScans).toEqual([{ id: added.photo.originalRevision, fileName: 'better.tif', width: 120, height: 90, needsRescan: true, original: added.better }]);
    expect(await page.evaluate(async match => (await storage.showScan(archiveKey, shown('a'), shown('a').otherScans[0].id, match)).faceTags, WIDER)).toEqual([tag('t1', 'Anna', expect.closeTo(30, 1), expect.closeTo(40, 1))]);

    const names = await files(page, kind, server);
    await page.evaluate(async match => { window.made = await storage.separateScan(archiveKey, shown('a'), 'a-legacy-v1', 'own', match); }, NARROWER);
    expect(await page.evaluate(() => [made.photo.id, made.separate.id, made.separate.originalUrl === shown('own').originalUrl, 'otherScans' in made.photo])).toEqual(['a', 'own', true, false]);
    let photos = await look(page);
    expect(Object.keys(photos).sort()).toEqual(['a', 'b', 'own']);
    expect(photos.a.otherScans ?? []).toEqual([]);
    expect(photos.own).toMatchObject({ fileName: 'a.tif', original: pictures.a.original, restored: pictures.a.restored, needsRescan: false, description: 'Garden', location: 'Nitra', notes: 'Album 3', people: ['Anna'], separateFrom: ['a'], preview: true });
    expect(photos.own).not.toHaveProperty('otherScans');
    expect(photos.own.faceTags[0].x).toBeCloseTo(10);
    // The files of the joined photo stay, and the new one has its own.
    expect(await files(page, kind, server)).toEqual(expect.arrayContaining(names));
    if (server) expect(await page.evaluate(() => [shown('own').originalUrl, shown('own').restoredUrl])).toEqual([expect.stringContaining('photos%2Fown%2F'), expect.stringContaining('photos%2Fown%2F')]);

    await page.evaluate(async match => { await storage.addScan(archiveKey, shown('own'), { dataUrl: picture('third'), fileName: 'third.tif' }, match); }, SAME);
    const before = (await look(page)).own, all = await files(page, kind, server);
    expect(before).not.toHaveProperty('needsRescan');
    await page.evaluate(() => storage.deleteScan(archiveKey, shown('own'), shown('own').otherScans[0].id));
    photos = await look(page);
    const { otherScans, ...rest } = before;
    expect(photos.own.otherScans ?? []).toEqual([]);
    expect({ ...photos.own, otherScans: undefined }).toEqual({ ...rest, otherScans: undefined });
    expect(await files(page, kind, server)).toEqual(all);
    // It is not there any more, and the shown one cannot go this way.
    expect(await page.evaluate(id => outcome(() => storage.deleteScan(archiveKey, shown('own'), id)), otherScans[0].id)).toBe('PhotoChangedElsewhere');
    expect(await page.evaluate(() => outcome(() => storage.deleteScan(archiveKey, shown('own'), shown('own').originalRevision)))).toBe('PhotoChangedElsewhere');
  });

  test(`a better scan is not marked any more once it is joined, whichever photo stays (${kind})`, async ({ page }) => {
    await open(page, kind, { ...pair('', { rescanOf: 'b' }), ...pair('2', {}, { rescanOf: 'a2' }), ...pair('3', { rescanOf: 'b3' }, { rescanOf: 'a' }) });
    // Until the other photo is gone the mark is what brings the pair back.
    await page.evaluate(() => failOnce('deletePhoto', 'before'));
    expect(await join(page, 'a', 'b')).toBe('Test failure');
    expect((await look(page)).a.rescanOf).toBe('b');
    for (const [kept, removed] of [['a', 'b'], ['a2', 'b2'], ['a3', 'b3']]) expect(await join(page, kept, removed)).toBe('done');
    const { a, a2, a3 } = await look(page);
    for (const photo of [a, a2]) expect(photo).not.toHaveProperty('rescanOf');
    expect(a3.rescanOf).toBe('a'); // what the other photo was a better scan of
    expect(await page.evaluate(() => ['a', 'a2', 'a3'].map(id => shown(id).rescanOf ?? null))).toEqual([null, null, 'a']);
  });

  // b was added as a better scan of x, and a as one of b.
  const chain = () => ({ ...pair('', { rescanOf: 'b' }, { rescanOf: 'x' }), x: { fileName: 'x.tif' } });
  const offered = page => page.evaluate(async () => (await import('/utils/duplicatePairs.ts')).waitingPairs(await storage.loadPhotos()).map(({ first, second }) => [first.id, second.id].sort().join('-')));
  for (const [kept, removed] of [['a', 'b'], ['b', 'a']]) test(`a join that stops anywhere leaves a pair to go on with (${kept} stays, ${kind})`, async ({ page }) => {
    const stops = { 'before the first save': () => failOnce('saveResult', 'before'), 'after the first save': () => failOnce('saveResult', 'after'), 'before the deletion': () => failOnce('deletePhoto', 'before'),
      'after the deletion': () => failOnce('deletePhoto', 'after'), 'before the last save': () => { const { adapter } = storage, { deletePhoto, saveResult } = adapter; adapter.deletePhoto = async (...args) => { await deletePhoto.apply(adapter, args); adapter.saveResult = () => { adapter.saveResult = saveResult; return Promise.reject(new Error('Test failure')); }; }; } };
    await open(page, kind, Object.assign({}, ...Object.keys(stops).map((_, n) => Object.fromEntries(Object.entries(chain()).map(([id, photo]) => [`${id}${n}`, { ...photo, ...(photo.rescanOf ? { rescanOf: `${photo.rescanOf}${n}` } : {}) }])))));
    for (const [n, [when, stop]] of Object.entries(stops).entries()) {
      await page.evaluate(stop => { const { adapter } = storage; window.steps = [adapter.saveResult, adapter.deletePhoto]; new Function(`return (${stop})()`)(); }, stop.toString());
      await join(page, `${kept}${n}`, `${removed}${n}`);
      await page.evaluate(() => { [storage.adapter.saveResult, storage.adapter.deletePhoto] = window.steps; });
      const left = await look(page), pairs = await offered(page);
      expect(pairs, when).toContain(left[`${removed}${n}`] ? `a${n}-b${n}` : `${kept}${n}-x${n}`);
      if (left[`${removed}${n}`]) expect(await join(page, `${kept}${n}`, `${removed}${n}`), when).toBe('done');
      const photos = await look(page);
      expect(photos[`${removed}${n}`], when).toBeUndefined();
      expect(photos[`${kept}${n}`], when).toMatchObject({ rescanOf: `x${n}`, mergedIds: [`${removed}${n}`] });
      expect(await offered(page), when).toContain(`${kept}${n}-x${n}`);
    }
  });

  test(`a join that is taken back leaves the pair (${kind})`, async ({ page }) => {
    await open(page, kind, chain());
    await page.evaluate(() => failOnce('deletePhoto', 'before'));
    expect(await join(page, 'a', 'b')).toBe('Test failure');
    await page.evaluate(() => elsewhere('b', { location: 'Vzorov' }));
    await look(page); // as after a reload
    expect(await join(page, 'a', 'b')).toBe('PhotoChangedElsewhere');
    const { a } = await look(page);
    expect([a.mergedIds ?? [], a.rescanOf]).toEqual([[], 'b']);
    expect((await offered(page)).sort()).toEqual(['a-b', 'b-x']);
    expect(await join(page, 'a', 'b')).toBe('done');
    expect((await look(page)).a).toMatchObject({ rescanOf: 'x', location: 'Vzorov' });
  });

  test(`a mark that could not be taken off does not stop the join, and makes no pair (${kind})`, async ({ page }) => {
    await open(page, kind, pair('', { rescanOf: 'b' }));
    await page.evaluate(() => failOnce('saveResult', 'before', 0));
    // The first save fails, so the joining does; the mark is saved last.
    expect(await join(page, 'a', 'b')).toBe('Test failure');
    await page.evaluate(() => {
      const { adapter } = storage, { deletePhoto, saveResult } = adapter;
      adapter.deletePhoto = async (...args) => { await deletePhoto.apply(adapter, args); adapter.saveResult = async () => { adapter.saveResult = saveResult; throw new Error('Test failure'); }; };
    });
    expect(await join(page, 'a', 'b')).toBe('done');
    const photos = await look(page);
    expect(Object.keys(photos)).toEqual(['a']);
    expect(photos.a).toMatchObject({ rescanOf: 'b', mergedIds: ['b'] });
    expect(await page.evaluate(async () => (await import('/utils/duplicatePairs.ts')).waitingPairs([shown('a')]))).toEqual([]);
  });

  test(`a scan that becomes a photo of its own is no better scan of another photo (${kind})`, async ({ page }) => {
    await open(page, kind, pair('', { rescanOf: 'b' }));
    await page.evaluate(async match => {
      await storage.addScan(archiveKey, shown('a'), { dataUrl: picture('better'), fileName: 'better.tif' }, match);
      await storage.separateScan(archiveKey, shown('a'), 'a-legacy-v1', 'own', match);
    }, SAME);
    const photos = await look(page);
    expect(photos.a.rescanOf).toBe('b');
    expect(photos.own).not.toHaveProperty('rescanOf');
  });

  test(`these can fail on the way, too (${kind})`, async ({ page }) => {
    const { pictures } = await open(page, kind, pair());
    const try_ = (step, when, work) => page.evaluate(async ({ step, when, work, match }) => { failOnce(step, when); return outcome(() => new Function('match', `return ${work}`)(match)); }, { step, when, work, match: SAME });
    const add = "storage.addScan(archiveKey, shown('b'), { dataUrl: window.better = picture('better'), fileName: 'better.tif' }, match)";
    const before = await look(page);
    for (const step of ['storeScan', 'saveResult']) {
      expect(await try_(step, 'before', add)).toBe('Test failure');
      expect(await look(page)).toEqual(before);
    }
    expect(await page.evaluate(match => outcome(() => storage.addScan(archiveKey, shown('b'), { dataUrl: 'data:image/png;base64,bm90IGFuIGltYWdl', fileName: 'x.png' }, match)), SAME)).not.toBe('done');
    expect(await look(page)).toEqual(before);
    // Saved, but nobody heard of it: doing it again does not add it twice.
    expect(await try_('saveResult', 'after', add)).toBe('Test failure');
    expect(await page.evaluate(work => outcome(() => new Function(`return ${work}`)()), add.replace(', match', ', null'))).toBe('PhotoChangedElsewhere');
    let photos = await look(page);
    expect(photos.b.otherScans).toEqual([expect.objectContaining({ original: pictures.b.original, restored: pictures.b.restored })]);

    const separate = id => `storage.separateScan(archiveKey, shown('b'), 'b-legacy-v1', '${id}', match)`;
    for (const [step, when] of [['storeScan', 'before'], ['storeScan', 'after'], ['savePhoto', 'before']]) {
      expect(await try_(step, when, separate('own'))).toBe('Test failure');
      expect(await look(page)).toEqual(photos);
    }
    for (const [step, when] of [['savePhoto', 'after'], ['saveResult', 'before']]) {
      expect(await try_(step, when, separate('own'))).toBe('Test failure');
      const between = await look(page);
      expect(between.b).toEqual(photos.b); // in both, not in none
      expect(between.own).toMatchObject({ original: pictures.b.original, restored: pictures.b.restored });
    }
    // Another id: the photo that is there already is the one.
    expect(await page.evaluate(async match => (await storage.separateScan(archiveKey, shown('b'), 'b-legacy-v1', 'other', match)).separate.id, SAME)).toBe('own');
    photos = await look(page);
    expect(Object.keys(photos).sort()).toEqual(['a', 'b', 'own']);
    expect(photos.b.otherScans ?? []).toEqual([]);
    // Nor does a separated scan ever take the place of another photo.
    await page.evaluate(match => storage.addScan(archiveKey, shown('b'), { dataUrl: picture('third'), fileName: 'third.tif' }, match), SAME);
    expect(await page.evaluate(match => outcome(() => storage.separateScan(archiveKey, shown('b'), shown('b').otherScans[0].id, 'a', match)), SAME)).not.toBe('done');
    expect((await look(page)).a).toEqual(photos.a);
  });

  test(`a photo brings all its scans along, also one that was joined before (${kind})`, async ({ page }) => {
    const { pictures } = await open(page, kind, { ...pair(), c: { fileName: 'c.tif', uploadDate: 9 } });
    expect(await join(page, 'b', 'c')).toBe('done');
    expect(await join(page, 'a', 'b')).toBe('done');
    const { a, ...others } = await look(page);
    expect(others).toEqual({});
    expect(a.mergedIds).toEqual(['c', 'b']);
    expect(a.otherScans.map(({ fileName, original }) => [fileName, original])).toEqual([['b.tif', pictures.b.original], ['c.tif', pictures.c.original]]);
  });

  test(`an interrupted join can be finished the other way round (${kind})`, async ({ page }) => {
    const { pictures } = await open(page, kind, pair('', { notes: 'Album 3' }, { notes: 'Attic' }));
    await page.evaluate(match => { failOnce('deletePhoto', 'before'); return outcome(() => storage.joinPhotos(archiveKey, shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {})); }, SAME);
    await look(page);
    expect(await join(page, 'b', 'a')).toBe('done');
    const { b, ...others } = await look(page);
    expect(others).toEqual({});
    expect(b).toMatchObject({ original: pictures.b.original, restored: pictures.b.restored, people: expect.arrayContaining(['Anna', 'Boris']), description: 'Garden', dateOfPhoto: '1950', notes: 'Album 3\n\nAttic', mergedIds: ['a'] });
    expect(b.otherScans).toEqual([expect.objectContaining({ fileName: 'a.tif', original: pictures.a.original })]);
  });

  test(`what the other photo got after an interrupted join comes along (${kind})`, async ({ page }) => {
    const { pictures } = await open(page, kind, { ...pair('', {}, { enhanced: false }), ...pair(1) });
    for (const n of ['', 1]) await page.evaluate(({ n, match }) => { failOnce('deletePhoto', 'before'); return outcome(() => storage.joinPhotos(archiveKey, shown(`a${n}`), shown(`b${n}`), match, { fields: {}, faces: {} }, async () => {})); }, { n, match: SAME });
    const { enhanced, better } = await page.evaluate(async match => {
      const enhanced = picture('enhanced'), better = picture('better');
      await storage.saveAiResult(archiveKey, 'b', enhanced, (stored, images) => ({ ...stored, ...images }));
      await storage.addScan(archiveKey, shown('b1'), { dataUrl: better, fileName: 'better.tif' }, match);
      return { enhanced, better };
    }, SAME);
    expect(await join(page, 'a', 'b')).toBe('done');
    expect(await join(page, 'a1', 'b1')).toBe('done');
    const photos = await look(page);
    expect(Object.keys(photos).sort()).toEqual(['a', 'a1']);
    expect(photos.a.otherScans).toEqual([expect.objectContaining({ original: pictures.b.original, restored: enhanced })]);
    expect(photos.a1.otherScans.map(({ original }) => original).sort()).toEqual([pictures.b1.original, better].sort());
  });

  test(`the other photo stays when a copy of its picture is not the same (${kind})`, async ({ page }) => {
    const { pictures } = await open(page, kind, pair());
    expect(await page.evaluate(match => {
      const { adapter } = storage, copy = adapter.storeScan;
      adapter.storeScan = async (id, images) => copy.call(adapter, id, { ...images, restoredUrl: `data:image/png;base64,${picture('b +').split(',')[1].slice(0, 200)}` });
      return outcome(() => storage.joinPhotos(archiveKey, shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {})).finally(() => { adapter.storeScan = copy; });
    }, SAME)).not.toBe('done');
    expect((await look(page)).b).toMatchObject({ original: pictures.b.original, restored: pictures.b.restored });
    // The next time it is copied again.
    expect(await join(page, 'a', 'b')).toBe('done');
    expect((await look(page)).a.otherScans).toEqual([expect.objectContaining({ original: pictures.b.original, restored: pictures.b.restored })]);
  });

  test(`a person whose place is not on the new scan stays on the photo (${kind})`, async ({ page }) => {
    await open(page, kind, pair('', { people: ['Anna', 'Dana'], faceTags: [tag('t1', 'Anna', 50, 50), tag('t3', 'Dana', 2, 2, { aiSuggested: true, aiAddedPerson: true }), tag('t4', 'Anna', 5, 5, { personId: 'p1' })] }));
    await page.evaluate(match => storage.addScan(archiveKey, shown('a'), { dataUrl: picture('part'), fileName: 'part.tif' }, match), NARROWER);
    expect((await look(page)).a).toMatchObject({ faceTags: [tag('t1', 'Anna', 50, 50)], people: ['Anna', 'Dana'], personIds: ['p1'], unconfirmed: { people: [{ name: 'Dana' }] } });
    // Without a match every position stays.
    await page.evaluate(() => storage.addScan(archiveKey, shown('b'), { dataUrl: picture('part'), fileName: 'part.tif' }, null));
    expect((await look(page)).b.faceTags).toEqual([tag('t2', 'Boris', 80, 20)]);
  });

  test(`nothing is written into another archive (${kind})`, async ({ page }) => {
    await open(page, kind, pair());
    const before = await look(page);
    expect(await page.evaluate(async match => Promise.all([
      () => storage.joinPhotos('another', shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {}),
      () => storage.addScan('another', shown('a'), { dataUrl: picture('x'), fileName: 'x.tif' }, match),
    ].map(outcome)), SAME)).toEqual(['ArchiveNotOpenError', 'ArchiveNotOpenError']);
    expect(await look(page)).toEqual(before);
  });
}

const notesOf = server_ => Object.fromEntries(Object.entries(server_).map(([id, { notes }]) => [id, notes]));
test('notes are joined in the cloud without entering the photo record', async ({ page }) => {
  const photos = Object.assign(pair('', { notes: 'Album 3' }, { notes: 'Attic' }), pair(1, {}, { notes: 'Attic' }), pair(2, { notes: 'Album 3' }, { notes: 'Attic' }), pair(3, { notes: 'Album 3' }, { notes: 'Attic' }));
  await open(page, 'cloud', photos);
  const notes = () => page.evaluate(async () => Object.fromEntries((await storage.loadPhotos()).map(({ id, notes }) => [id, notes])));
  expect(await join(page, 'a', 'b')).toBe('done');
  expect(await join(page, 'a1', 'b1')).toBe('done');
  expect(await join(page, 'a2', 'b2', { choices: { fields: { notes: 'removed' }, faces: {} } })).toBe('done');
  expect(await join(page, 'a3', 'b3', { choices: { fields: { notes: 'kept' }, faces: {} } })).toBe('done');
  expect(await page.evaluate(() => shown('a').notes)).toBe('Album 3\n\nAttic');
  expect(await notes()).toEqual({ a: 'Album 3\n\nAttic', a1: 'Attic', a2: 'Attic', a3: 'Album 3' });
});

for (const refused of [false, true]) test(`cloud: a scan added while the file details could not be loaded ${refused ? 'is stored without its own' : 'keeps its own, and replaces none'}`, async ({ page }) => {
  const { server, records } = await open(page, 'cloud', { a: pair().a }), old = { 'a-legacy-v1': { fileName: 'a.tif', back: 'To Eva' } };
  const warnings = [];
  page.on('console', message => { if (message.type() === 'warning' && message.text().includes('file details')) warnings.push(message.text()); });
  records.photoFiles = { a: { scans: structuredClone(old) } };
  server.deniedLists.push('photoFiles');
  if (refused) server.deniedRecords.push('photoFiles');
  const added = await page.evaluate(async match => {
    await storage.loadPhotos();
    const { originalRevision, fileDetails } = await storage.addScan(archiveKey, shown('a'), { dataUrl: picture('better'), fileName: 'better.jpg', details: { fileName: 'better.tif', title: 'Lake' } }, match);
    return { originalRevision, fileDetails };
  }, SAME);
  expect(records.photos.a).toMatchObject({ fileName: 'better.jpg', originalRevision: added.originalRevision, otherScans: [{ id: 'a-legacy-v1' }] });
  const own = { [added.originalRevision]: { fileName: 'better.tif', title: 'Lake' } };
  expect(added.fileDetails).toEqual(refused ? undefined : own);
  expect(records.photoFiles.a.scans).toEqual({ ...old, ...(refused ? {} : own) });
  expect(warnings).toHaveLength(refused ? 2 : 1); // the first one is about the list
});

test('cloud: a failure between the photo and its notes loses no notes, and none are there twice', async ({ page }) => {
  const { server } = await open(page, 'cloud', Object.assign({}, ...['', 1, 2, 3].map(n => pair(n, { notes: 'Album 3' }, { notes: 'Attic' }))));
  const interrupted = (n, step, when, choices = {}) => page.evaluate(({ n, step, when, choices, match }) => { failOnce(step, when); return outcome(() => storage.joinPhotos(archiveKey, shown(`a${n}`), shown(`b${n}`), match, { fields: choices, faces: {} }, async () => {})); }, { n, step, when, choices, match: SAME });
  for (const [n, step, when, choices] of [['', 'savePhoto', 'before'], [1, 'savePhoto', 'after'], [2, 'deletePhoto', 'before'], [3, 'savePhoto', 'before', { notes: 'removed' }]]) expect(await interrupted(n, step, when, choices)).toBe('Test failure');
  // Someone writes more meanwhile.
  await page.evaluate(() => elsewhere('a2', { notes: 'Album 3\n\nAttic\nand the cellar' }));
  await look(page);
  for (const n of ['', 1, 2, 3]) expect(await join(page, `a${n}`, `b${n}`)).toBe('done');
  expect(await page.evaluate(async () => Object.fromEntries((await storage.loadPhotos()).map(({ id, notes }) => [id, notes])))).toEqual({
    a: 'Album 3\n\nAttic', a1: 'Album 3\n\nAttic', a2: 'Album 3\n\nAttic\nand the cellar', a3: 'Album 3\n\nAttic' });
  expect(server.written.filter(({ path, fields }) => path.startsWith('photos/') && fields && 'notes' in fields)).toEqual([]);
});

test('cloud: half of a copy, or no connection, changes nothing', async ({ page }) => {
  const { server } = await open(page, 'cloud', pair());
  const before = await look(page), names = [...server.files];
  const enhanced = url => url.hostname === 'firebasestorage.googleapis.com' && (url.searchParams.get('name') || '').endsWith('-restored');
  await page.route(enhanced, route => route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, json: { error: { code: 403, message: 'Denied' } } }));
  expect(await join(page, 'a', 'b')).not.toBe('done');
  expect(await look(page)).toEqual(before);
  expect([...server.files]).toEqual(names); // the half that arrived is gone
  await page.unroute(enhanced);
  server.online = false;
  expect(await join(page, 'a', 'b')).not.toBe('done');
  server.online = true;
  expect(await look(page)).toEqual(before);
  server.files.delete('photos/b/restored'); // an enhanced version that cannot be read is no reason to go on without it
  expect(await join(page, 'a', 'b')).toBe('PictureLost');
  const records = await page.evaluate(async () => (await storage.loadPhotos()).map(({ id, mergedIds }) => [id, mergedIds]));
  expect(records.sort()).toEqual([['a', undefined], ['b', undefined]]);
});

test('folder: a missing picture stops everything, and a file is never written over', async ({ page }) => {
  await open(page, 'folder', pair());
  const names = await files(page, 'folder');
  await page.evaluate(async () => { await storage.adapter.imagesHandle.removeEntry('b_restored.png'); await storage.loadPhotos(); });
  expect(await join(page, 'a', 'b')).not.toBe('done');
  const photos = await look(page);
  expect(photos.a).not.toHaveProperty('mergedIds');
  expect(photos.b.original).toBeTruthy();
  expect(await files(page, 'folder')).toEqual(expect.arrayContaining(names.filter(name => name !== 'b_restored.png')));
});

test('folder: pictures changed in another tab are read again', async ({ page }) => {
  await open(page, 'folder', pair());
  const result = await page.evaluate(async match => {
    const { adapter } = storage, known = shown('a');
    const same = await storage.refreshPhoto('a') === known;
    // Another tab has a cache of its own: this one is put back to what it knew.
    await storage.addScan(archiveKey, known, { dataUrl: window.better = picture('better'), fileName: 'better.tif' }, match);
    storage.thumbnailCache(adapter).set('a', { source: known.originalUrl, photo: known });
    const latest = await storage.refreshPhoto('a');
    const read = async url => { const blob = await (await fetch(url)).blob(); return new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob); }); };
    return { same, shows: await read(latest.originalUrl) === better, fileName: latest.fileName, scans: latest.otherScans.length };
  }, SAME);
  expect(result).toEqual({ same: true, shows: true, fileName: 'better.tif', scans: 1 });
});

// --- Turning a photo

/** Turns the photo to the right. `between`: another device saves this in it when everything is ready to be saved. */
const rotate = (page, id, { between, files, page: changes = {} } = {}) => page.evaluate(({ id, between, files, changes }) => {
  const { adapter } = storage, { savePhoto, saveResult } = adapter;
  if (between) {
    const first = async () => { Object.assign(adapter, { savePhoto, saveResult }); await elsewhere(id, between, files); };
    adapter.savePhoto = async (...args) => { await first(); return savePhoto.apply(adapter, args); };
    adapter.saveResult = async (...args) => { if (args[3]) await first(); return saveResult.apply(adapter, args); }; // with new pictures
  }
  return outcome(() => storage.rotatePhoto({ ...shown(id), ...changes }, 1)).finally(() => Object.assign(adapter, { savePhoto, saveResult }));
}, { id, between, files, changes });
const sizeOf = (page, source) => page.evaluate(async source => { const { width, height } = await createImageBitmap(await (await fetch(source)).blob()); return [width, height]; }, source);

for (const kind of KINDS) {
  test(`turning does not undo what another device joined just before it is saved (${kind})`, async ({ page }) => {
    const { server } = await open(page, kind, pair());
    const joinedElsewhere = { mergedIds: ['x'], otherScans: [{ id: 'x-1', originalUrl: 'data:image/png;base64,AAAA', fileName: 'x.tif', width: 1, height: 1 }] };
    const before = await look(page), kept = await files(page, kind, server);
    expect(await rotate(page, 'b', { between: joinedElsewhere })).toBe('PhotoChangedElsewhere');
    const after = await look(page);
    expect(after.b).toMatchObject({ ...before.b, mergedIds: ['x'], otherScans: [{ id: 'x-1', fileName: 'x.tif' }] });
    expect(after.a).toEqual(before.a);
    const left = await files(page, kind, server);
    expect(left).toEqual(expect.arrayContaining(kept));
    if (kind === 'cloud') expect(left.filter(name => name.includes('/thumbnail-'))).toEqual([]); // refused before anything was sent
    // Seen now, so it can be turned, and keeps what was joined.
    expect(await rotate(page, 'b')).toBe('done');
    const { b } = await look(page);
    expect(b).toMatchObject({ mergedIds: ['x'], otherScans: [{ id: 'x-1', fileName: 'x.tif' }], faceTags: [{ id: 't2', name: 'Boris', x: 80, y: 80 }], thumbnailSource: 'restored', preview: true, needsRescan: true });
    expect(b.originalRevision).not.toBe(before.b.originalRevision);
    expect(await sizeOf(page, b.original)).toEqual([60, 80]);
    expect(await sizeOf(page, b.restored)).toEqual([60, 80]);
  });

  test(`turning keeps what another device did before, and what is not saved yet on this page (${kind})`, async ({ page }) => {
    await open(page, kind, pair('', { notes: 'Album' }));
    await page.evaluate(() => elsewhere('a', { location: 'Nitra', faceTags: [...shown('a').faceTags, { id: 't9', name: 'Eva', x: 10, y: 20 }] }));
    expect(await rotate(page, 'a', { page: { description: 'Typed here', notes: 'Attic' } })).toBe('done');
    const expected = { description: 'Typed here', notes: 'Attic', location: 'Nitra', faceTags: [{ id: 't1', x: 50, y: 50 }, { id: 't9', x: 80, y: 10 }] };
    expect((await look(page)).a).toMatchObject(expected);
    expect(await page.evaluate(() => shown('a'))).toMatchObject(expected);
  });
}

test('an edit never puts back the old picture of a photo', async ({ page }) => {
  await open(page, 'browser', pair());
  const before = await look(page);
  expect(await page.evaluate(() => outcome(() => storage.savePhoto({ ...shown('a'), originalUrl: picture('old') })))).toBe('PhotoChangedElsewhere');
  expect(await look(page)).toEqual(before);
});

// --- A save that went through, but whose answer was lost

/** The next save of photo `id` gets no answer, though it is done. `then` happens right after it, on another device. */
const loseAnswer = (server, records, id, then) => {
  let lost = false;
  const push = server.commits.push;
  server.refuse = body => {
    if (!lost && JSON.parse(body).writes?.some(({ update }) => update?.name.endsWith(`/photos/${id}`))) {
      lost = true;
      server.loseCommit = 'after';
      server.commits.push = by => { server.commits.push = push; if (then) then(records.photos[id]); return push.call(server.commits, by); };
    }
    return false;
  };
  return () => lost;
};
/** Every file that a record names, by its path. */
const namedFiles = record => [record, ...record.otherScans || []].flatMap(scan => [scan.originalUrl, scan.restoredUrl, scan.thumbnailUrl]).filter(address => address?.startsWith('http'))
  .map(address => decodeURIComponent(new URL(address).pathname.split('/o/')[1]));
/** An enhanced version, saved as the app does it: only if there is no newer one. */
const enhance = page => page.evaluate(() => {
  const before = shown('b').restoredUrl;
  return outcome(() => storage.saveAiResult(archiveKey, 'b', picture('enhanced'), (stored, images) => {
    if (stored.restoredUrl !== before) throw new Error('newer');
    return { ...stored, ...images };
  }));
});
const SAVES = {
  turning: page => rotate(page, 'b'),
  'adding a scan': page => page.evaluate(match => outcome(() => storage.addScan(archiveKey, shown('b'), { dataUrl: picture('better'), fileName: 'better.tif' }, match)), SAME),
  'showing a scan': page => page.evaluate(match => outcome(() => storage.showScan(archiveKey, shown('b'), 'x-1', match)), SAME),
  enhancing: enhance,
  joining: page => join(page, 'b', 'a'),
};
for (const [what, save] of Object.entries(SAVES)) for (const [when, then] of [['', undefined], [', and another device goes on from there', record => { record.location = 'Nitra'; record.faceTags = [...record.faceTags, { id: 't9', name: 'Eva', x: 10, y: 10 }]; }]]) {
  test(`${what} is done when only the answer is lost${when}`, async ({ page }) => {
    const { server, records } = await open(page, 'cloud', pair('', {}, { otherScans: [{ id: 'x-1', originalUrl: link('photos/b/x'), fileName: 'x.tif', width: 80, height: 60 }] }));
    server.files.add('photos/b/x');
    server.contents.set('photos/b/x', server.contents.get('photos/a/original'));
    const before = structuredClone(records.photos.b), lost = loseAnswer(server, records, 'b', then);
    expect(await save(page)).toBe('done');
    expect(Boolean(records.photos.a)).toBe(what !== 'joining');
    expect(lost()).toBe(true);
    const { b } = records.photos;
    expect(b).not.toEqual(before);
    if (then) expect(b.location).toBe('Nitra');
    expect(namedFiles(b).filter(name => !server.files.has(name))).toEqual([]);
    if (what === 'turning') expect(b.faceTags).toEqual([expect.objectContaining({ x: 80, y: 80 }), ...then ? [expect.objectContaining({ x: 10, y: 10 })] : []]); // once
    if (what === 'joining') expect(b.otherScans).toHaveLength(2);
    // The page has what is stored, also what came after it.
    const { originalRevision, restoredUrl, location, faceTags } = await page.evaluate(() => shown('b'));
    expect({ originalRevision, restored: Boolean(restoredUrl), location, faceTags }).toEqual({ originalRevision: b.originalRevision, restored: Boolean(b.restoredUrl), location: b.location, faceTags: b.faceTags });
  });
}

test('the page shows the picture that another device put in place while the answer was lost', async ({ page }) => {
  const { server, records } = await open(page, 'cloud', pair('', {}, { otherScans: [{ id: 'x-1', originalUrl: link('photos/b/x'), fileName: 'x.tif', width: 80, height: 60 }] }));
  await page.evaluate(() => {
    const { photo } = storage.thumbnailCache(storage.adapter).get('b');
    Object.assign(photo, { faceRecognition: { modelId: 'test', faces: [] }, similarityIndex: { modelId: 'test' } });
  });
  const theirs = link('photos/a/original');
  const lost = loseAnswer(server, records, 'b', record => { Object.assign(record, { originalUrl: theirs, thumbnailUrl: theirs, thumbnailSource: 'original', originalRevision: 'theirs' }); delete record.restoredUrl; });
  expect(await page.evaluate(() => outcome(() => storage.deleteScan(archiveKey, shown('b'), 'x-1')))).toBe('done');
  expect(lost()).toBe(true);
  const { b } = records.photos, now = await page.evaluate(() => shown('b'));
  expect(b.otherScans).toBeUndefined();
  expect(now).toMatchObject({ originalUrl: theirs, thumbnailUrl: theirs, thumbnailSource: 'original', originalRevision: 'theirs' });
  // What was computed from the picture before says nothing about this one.
  expect([now.restoredUrl, now.faceRecognition, now.similarityIndex, now.otherScans]).toEqual([undefined, undefined, undefined, undefined]);
});

test('an enhanced version is saved while another device puts another picture in place: the page drops what it knew about the one before', async ({ page }) => {
  const { server, records } = await open(page, 'cloud', pair());
  await page.evaluate(() => {
    const { photo } = storage.thumbnailCache(storage.adapter).get('b');
    Object.assign(photo, { faceRecognition: { modelId: 'test', faces: [] }, similarityIndex: { modelId: 'test' }, duplicateCheck: { version: 1 } });
  });
  const theirs = link('photos/a/original');
  const lost = loseAnswer(server, records, 'b', record => Object.assign(record, { originalUrl: theirs, originalRevision: 'theirs' }));
  expect(await enhance(page)).toBe('done');
  expect(lost()).toBe(true);
  const now = await page.evaluate(() => shown('b'));
  expect(now).toMatchObject({ originalUrl: theirs, originalRevision: 'theirs', restoredUrl: expect.any(String) });
  expect([now.faceRecognition, now.similarityIndex, now.duplicateCheck]).toEqual([undefined, undefined, undefined]);
});

test('an enhanced version is refused when there is a newer one, and its files are removed', async ({ page }) => {
  const { server, records } = await open(page, 'cloud', pair());
  records.photos.b.restoredUrl = link('photos/a/original'); // made on another device
  const kept = await files(page, 'cloud', server), before = structuredClone(records.photos.b);
  expect(await enhance(page)).toBe('newer');
  expect(await files(page, 'cloud', server)).toEqual(kept);
  expect(records.photos.b).toEqual(before);
});

// --- File details go with their scan

const TINY = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const A = 'a-legacy-v1', B = 'b-legacy-v1';
const FILES = {
  a: { fileName: 'a.tif', back: 'To Eva' }, x: { fileName: 'other-x.tif', title: 'Another scan' }, b: { fileName: 'b.tif', title: 'Lake', keywords: ['Lake', 'Summer'], printSize: '9 × 13 cm', printSizeCalculated: true, camera: { make: 'Vzor' } },
  bx: { fileName: 'x.tif', comment: 'Pier 1975' }, old: { fileName: 'b.tif', back: 'Typed under an old name' },
};
/** Both have a scan "x-1", with different pictures. `b` has details of a scan that is not there any more, too. */
const withFiles = (first = {}, second = {}) => {
  const other = (originalUrl, fileName) => ({ otherScans: [{ id: 'x-1', originalUrl, fileName, width: 1, height: 1 }] });
  return pair('', { ...other(TINY, 'other-x.tif'), fileDetails: { [A]: FILES.a, 'x-1': FILES.x }, ...first }, { ...other('data:image/png;base64,AAAA', 'x.tif'), fileDetails: { [B]: FILES.b, 'x-1': FILES.bx, old: FILES.old }, ...second });
};
/** The other scan of `b` can be opened, too. */
const withTinyScan = () => withFiles({}, { otherScans: [{ id: 'x-1', originalUrl: TINY, fileName: 'x.tif', width: 1, height: 1 }] });
const JOINED = { [A]: FILES.a, 'x-1': FILES.x, [B]: FILES.b, 'x-1-b': FILES.bx, 'old~b': FILES.old };
/** Without the marks of what was copied, which stay until everything is done. */
const said = details => Object.fromEntries(Object.entries(details).filter(([name]) => !name.endsWith('~base')));
const detailsOf = async (page, id) => (await look(page))[id]?.fileDetails;
const shownFiles = (page, id) => page.evaluate(id => shown(id)?.fileDetails, id);
/** Does this work with `storage`; `fail`: [step, when, skip] as in failOnce. */
const act = (page, work, fail) => page.evaluate(({ work, fail, match }) => {
  if (fail) failOnce(...fail);
  return outcome(() => new Function('match', `return ${work}`)(match));
}, { work, fail, match: SAME });
const JOIN = "storage.joinPhotos(archiveKey, shown('a'), shown('b'), match, { fields: {}, faces: {} }, async () => {})";
const TURN = "storage.rotatePhoto(shown('b'), 1)";
const DELETE = "storage.deleteScan(archiveKey, shown('a'), 'x-1')";
const SEPARATE = "storage.separateScan(archiveKey, shown('b'), 'x-1', 'own', match)";
const warningsOf = page => {
  const warnings = [];
  page.on('console', message => { if (message.type() === 'warning' && message.text().includes('file details')) warnings.push(message.text()); });
  return warnings;
};

for (const kind of KINDS) {
  test(`joining brings the file details of every scan, also under another name (${kind})`, async ({ page }) => {
    const { records } = await open(page, kind, withFiles());
    expect(await act(page, JOIN)).toBe('done');
    expect(await shownFiles(page, 'a')).toEqual(JOINED);
    const { a, b } = await look(page);
    expect(b).toBeUndefined();
    expect(a.otherScans.map(({ id }) => id)).toEqual(['x-1', B, 'x-1-b']);
    expect(a.fileDetails).toEqual(JOINED);
    if (records) { expect(records.photoFiles).toEqual({ a: { scans: JOINED, changedBy: 'anna@example.invalid', changedVia: 'app' } }); expect(records.photos.a).not.toHaveProperty('fileDetails'); }
  });

  // They are copied before the record, and once more before the deletion.
  for (const fail of [['changeFileDetails', 'before'], ['changeFileDetails', 'after'], ['saveResult', 'before'], ['saveResult', 'after'], ['changeFileDetails', 'before', 1], ['changeFileDetails', 'after', 1], ['deletePhoto', 'before'], ['deletePhoto', 'after']]) {
    test(`a join interrupted at ${fail.join(' ')} is finished later and has the file details once (${kind})`, async ({ page }) => {
      const photos = withFiles();
      await open(page, kind, photos);
      expect(await act(page, JOIN, fail)).toBe('Test failure');
      const { a, b } = await look(page);
      if (b) expect(said(b.fileDetails)).toEqual(photos.b.fileDetails); else expect(a.fileDetails).toMatchObject(JOINED);
      expect(a.fileDetails).toMatchObject(photos.a.fileDetails);
      // Whatever the record names has its details.
      for (const { id } of a.otherScans) expect(a.fileDetails[id]).toEqual(JOINED[id]);
      // The page still shows the other photo when only the answer was lost.
      expect(b ? await act(page, JOIN) : await page.evaluate(({ removed, match }) => outcome(() => storage.joinPhotos(archiveKey, shown('a'), removed, match, { fields: {}, faces: {} }, async () => {})), { removed: { id: 'b' }, match: SAME })).toBe('done');
      expect(await shownFiles(page, 'a')).toEqual(JOINED);
      expect(await look(page)).toMatchObject({ a: { fileDetails: JOINED } });
      expect(Object.keys(await detailsOf(page, 'a')).sort()).toEqual(Object.keys(JOINED).sort());
      expect(await detailsOf(page, 'b')).toBeUndefined();
    });
  }

  test(`file details changed on both sides of an interrupted join are all there (${kind})`, async ({ page }) => {
    await open(page, kind, withFiles());
    expect(await act(page, JOIN, ['deletePhoto', 'before'])).toBe('Test failure');
    await page.evaluate(async B => {
      await elsewhere('b', {}, { [B]: { path: 'c/b.tif', back: 'Added there', printSize: '10 × 15 cm', printSizeCalculated: undefined } });
      await elsewhere('a', {}, { [B]: { printSize: '13 × 18 cm', printSizeCalculated: undefined } });
    }, B);
    // Nobody is asked, as details alone make no other photo of it. Trying more than once does not lose who said what.
    expect(await act(page, JOIN, ['deletePhoto', 'before'])).toBe('Test failure');
    await look(page);
    expect(await act(page, JOIN)).toBe('done');
    const { printSizeCalculated: _, ...theirs } = { ...FILES.b, path: 'c/b.tif', back: 'Added there', printSize: '10 × 15 cm' };
    const details = await detailsOf(page, 'a');
    expect(details).toEqual({ ...JOINED, [B]: { ...theirs, printSize: '13 × 18 cm' }, [`${B}~b`]: theirs });
    expect(await shownFiles(page, 'a')).toEqual(details);
  });

  test(`file details typed just before the deletion are not deleted (${kind})`, async ({ page }) => {
    await open(page, kind, withFiles());
    expect(await page.evaluate(({ work, B, match }) => {
      const { adapter } = storage, { deletePhoto } = adapter;
      adapter.deletePhoto = async (...args) => { adapter.deletePhoto = deletePhoto; await elsewhere('b', {}, { [B]: { back: 'Just now' } }); return deletePhoto.apply(adapter, args); };
      return outcome(() => new Function('match', `return ${work}`)(match));
    }, { work: JOIN, B, match: SAME })).toBe('PhotoChangedElsewhere');
    expect((await detailsOf(page, 'b'))[B].back).toBe('Just now');
    expect(await act(page, JOIN)).toBe('done');
    expect(await detailsOf(page, 'a')).toEqual({ ...JOINED, [B]: { ...FILES.b, back: 'Just now' } });
  });

  test(`turning takes the file details to the scan's new name, and the waiting name in them (${kind})`, async ({ page }) => {
    const { fileDetails } = withFiles().b, keywords = ['Osoba: Eva Vzorová'];
    await open(page, kind, withFiles({}, { faceTags: [], autoSuggestions: { faces: false, metadata: false, file: true }, fileDetails: { ...fileDetails, [B]: { ...FILES.b, keywords } } }));
    expect(await act(page, "storage.rotatePhoto({ ...shown('b'), fileDetails: { ...shown('b').fileDetails, 'x-1': { fileName: 'x.tif', back: 'Not saved yet' } } }, 1)")).toBe('done');
    const { b } = await look(page), expected = { [b.originalRevision]: { ...FILES.b, keywords }, 'x-1': { fileName: 'x.tif', back: 'Not saved yet' }, old: FILES.old };
    expect(b.originalRevision).not.toBe('legacy-v1');
    expect(b.fileDetails).toEqual(expected);
    expect(b.autoSuggestions.file).toBe(true);
    expect(await shownFiles(page, 'b')).toEqual(expected);
    // Once the face of the turned scan is known.
    expect(await page.evaluate(async () => {
      const { fileFace } = await import('/utils/automaticPhotoSuggestions.ts'), { SFACE_MODEL_ID } = await import('/services/faceRecognition.ts');
      const face = { id: 'f', x: 10, y: 10, width: 20, height: 20, confidence: 1, embedding: Array.from({ length: 128 }, (_, index) => Number(!index)) };
      return fileFace({ ...shown('b'), faceRecognition: { modelId: SFACE_MODEL_ID, faces: [face] } }, [{ id: 'eva', name: 'Eva Vzorová' }])?.name;
    })).toBe('Eva Vzorová');
  });

  for (const [fail, result] of [[['changeFileDetails', 'before'], 'Test failure'], [['changeFileDetails', 'after'], 'Test failure'], [['saveResult', 'before'], 'Test failure'], [['saveResult', 'after'], 'Test failure'], [['changeFileDetails', 'before', 1], 'done'], [['changeFileDetails', 'after', 1], 'done']]) {
    test(`a turn that fails at ${fail.join(' ')} leaves the file details with the shown scan (${kind})`, async ({ page }) => {
      const warnings = warningsOf(page);
      await open(page, kind, withFiles());
      expect(await act(page, TURN, fail)).toBe(result);
      if (result === 'done') expect(warnings).toHaveLength(1);
      const shownDetails = async () => { const { b } = await look(page); return b.fileDetails[b.originalRevision === 'legacy-v1' ? B : b.originalRevision]; };
      if (result === 'done') expect(await page.evaluate(() => shown('b').fileDetails[shown('b').originalRevision])).toEqual(FILES.b);
      expect(await shownDetails()).toEqual(FILES.b);
      expect(await detailsOf(page, 'b')).toMatchObject({ 'x-1': FILES.bx, old: FILES.old });
      expect(await act(page, TURN)).toBe('done');
      expect(await shownDetails()).toEqual(FILES.b);
    });
  }

  test(`file details typed elsewhere during a turn are not lost (${kind})`, async ({ page }) => {
    await open(page, kind, withFiles());
    // A new field comes along.
    expect(await rotate(page, 'b', { between: {}, files: { [B]: { back: 'Just now' } } })).toBe('done');
    let { b } = await look(page);
    expect(b.fileDetails).toEqual({ [b.originalRevision]: { ...FILES.b, back: 'Just now' }, 'x-1': FILES.bx, old: FILES.old });
    expect(await shownFiles(page, 'b')).toEqual(b.fileDetails);
    // So does another value for one that was copied, and an emptied one.
    expect(await rotate(page, 'b', { between: {}, files: { [b.originalRevision]: { back: 'Changed', printSize: undefined, printSizeCalculated: undefined } } })).toBe('done');
    ({ b } = await look(page));
    const { printSize: _size, printSizeCalculated: _mark, ...others } = FILES.b;
    expect(b.fileDetails).toEqual({ [b.originalRevision]: { ...others, back: 'Changed' }, 'x-1': FILES.bx, old: FILES.old });
    expect(await shownFiles(page, 'b')).toEqual(b.fileDetails);
  });

  test(`a scan takes its file details to a photo of its own, and only its own are deleted with it (${kind})`, async ({ page }) => {
    const { records } = await open(page, kind, withTinyScan());
    // Showing another scan moves nothing. What was typed elsewhere meanwhile is no reason to stop.
    await page.evaluate(B => elsewhere('b', {}, { [B]: { back: 'Elsewhere' } }), B);
    const b = { ...FILES.b, back: 'Elsewhere' };
    expect(await act(page, `storage.addScan(archiveKey, shown('b'), { dataUrl: window.better = picture('better'), fileName: 'better.tif' }, match)`)).toBe('done');
    expect(await act(page, `storage.showScan(archiveKey, shown('b'), '${B}', match)`)).toBe('done');
    expect(await detailsOf(page, 'b')).toEqual({ [B]: b, 'x-1': FILES.bx, old: FILES.old });
    await page.evaluate(() => elsewhere('b', {}, { 'x-1': { back: 'Pier' } }));
    expect(await act(page, SEPARATE)).toBe('done');
    const own = { 'x-1': { ...FILES.bx, back: 'Pier' } };
    expect([await shownFiles(page, 'own'), await shownFiles(page, 'b')]).toEqual([own, { [B]: b, old: FILES.old }]);
    expect([await detailsOf(page, 'own'), await detailsOf(page, 'b')]).toEqual([own, { [B]: b, old: FILES.old }]);
    if (records) for (const photo of Object.values(records.photos)) expect(photo).not.toHaveProperty('fileDetails');

    expect(await act(page, "storage.deleteScan(archiveKey, shown('a'), 'x-1')")).toBe('done');
    expect([await shownFiles(page, 'a'), await detailsOf(page, 'a')]).toEqual([{ [A]: FILES.a }, { [A]: FILES.a }]);
  });

  for (const fail of [['changeFileDetails', 'before'], ['changeFileDetails', 'after'], ['savePhoto', 'before'], ['savePhoto', 'after'], ['saveResult', 'before'], ['saveResult', 'after'], ['changeFileDetails', 'before', 1], ['changeFileDetails', 'after', 1]]) {
    test(`a separation that fails at ${fail.join(' ')} loses no file details (${kind})`, async ({ page }) => {
      await open(page, kind, withTinyScan());
      const done = fail[0] === 'changeFileDetails' && fail[2];
      expect(await act(page, SEPARATE, fail)).toBe(done ? 'done' : 'Test failure');
      let { b, own } = await look(page);
      if (b.otherScans) expect(b.fileDetails['x-1']).toEqual(FILES.bx);
      if (own) expect(own).toMatchObject({ original: TINY, fileDetails: { 'x-1': FILES.bx } });
      expect(own || b.otherScans).toBeTruthy();
      if (b.otherScans) {
        expect(await act(page, SEPARATE)).toBe('done');
        ({ b, own } = await look(page));
        expect(b.fileDetails).toEqual({ [B]: FILES.b, old: FILES.old });
      }
      // What was copied stays beside it when the last step never came; nobody sees that.
      if (done && fail[1] === 'before' || fail.join() === 'saveResult,after') expect(own.fileDetails).toMatchObject({ 'x-1': FILES.bx }); else expect(own.fileDetails).toEqual({ 'x-1': FILES.bx });
      expect(b.fileDetails).toMatchObject({ [B]: FILES.b, old: FILES.old });
    });
  }

  test(`what describes the print stays with the photo when a scan is deleted (${kind})`, async ({ page }) => {
    const own = { ...FILES.a, printSize: '9 × 13 cm' }, calculated = { ...own, printSizeCalculated: true };
    // The shown scan, the deleted one, what another photo said about that, and the shown one afterwards.
    const cases = [
      [undefined, { ...FILES.x, path: 'c/x.tif', originalScan: 'x', back: 'Pier', printSize: '10 × 15 cm' }, undefined, { back: 'Pier', printSize: '10 × 15 cm' }],
      [own, { back: 'Pier\n1975', printSize: '10 × 15 cm' }, undefined, { ...own, back: 'To Eva\nPier\n1975' }],
      [own, { back: 'To Eva' }, { back: 'Lake', printSize: '10 × 15 cm' }, { ...own, back: 'To Eva\nLake' }],
      [calculated, { printSize: '10 × 15 cm' }, undefined, { ...own, printSize: '10 × 15 cm' }],
      [FILES.a, { printSize: '10 × 15 cm', printSizeCalculated: true }, undefined, FILES.a],
    ];
    await open(page, kind, Object.fromEntries(cases.map(([shown, gone, second], n) => [`a${n}`, withFiles({ fileDetails: { ...(shown ? { [`a${n}-legacy-v1`]: shown } : {}), 'x-1': gone, ...(second ? { 'x-1~c': second } : {}) } }).a])));
    for (const [n, [, , , expected]] of cases.entries()) {
      expect(await act(page, `storage.deleteScan(archiveKey, shown('a${n}'), 'x-1')`)).toBe('done');
      expect([await shownFiles(page, `a${n}`), await detailsOf(page, `a${n}`)], `case ${n}`).toEqual(Array(2).fill({ [`a${n}-legacy-v1`]: expected }));
    }
  });

  for (const fail of [['changeFileDetails', 'before'], ['changeFileDetails', 'after'], ['saveResult', 'before'], ['saveResult', 'after'], ['changeFileDetails', 'before', 1], ['changeFileDetails', 'after', 1]]) {
    test(`deleting a scan that fails at ${fail.join(' ')} loses no text on the back, and has it once (${kind})`, async ({ page }) => {
      await open(page, kind, withFiles({ fileDetails: { [A]: FILES.a, 'x-1': { ...FILES.x, back: 'Pier' } } }));
      const remove = "storage.deleteScan(archiveKey, shown('a'), 'x-1')", backs = details => Object.values(details).map(({ back }) => back);
      expect(await act(page, remove, fail)).toBe(fail[2] ? 'done' : 'Test failure');
      let { a } = await look(page);
      expect(a.otherScans || a.fileDetails[A].back === 'To Eva\nPier').toBeTruthy();
      expect(backs(a.fileDetails).join('\n')).toContain('Pier');
      if (a.otherScans) { expect(await act(page, remove)).toBe('done'); ({ a } = await look(page)); expect(a.fileDetails).toEqual({ [A]: { ...FILES.a, back: 'To Eva\nPier' } }); }
      expect(a.fileDetails[A]).toEqual({ ...FILES.a, back: 'To Eva\nPier' });
      if (fail[2]) expect(await shownFiles(page, 'a')).toMatchObject({ [A]: { back: 'To Eva\nPier' } });
    });
  }

  test(`a text on the back typed elsewhere while its scan is deleted goes over, too, and a corrected one is not doubled (${kind})`, async ({ page }) => {
    const photos = () => withFiles({ fileDetails: { [A]: FILES.a, 'x-1': { back: 'Pier' } } });
    await open(page, kind, photos());
    const typing = (id, files) => page.evaluate(({ id, files }) => {
      const { adapter } = storage, { saveResult } = adapter;
      adapter.saveResult = async (...args) => {
        let writes = false;
        const [, , decide] = args;
        args[2] = (record, images) => { const next = decide(record, images); writes = next !== record; return record; };
        await saveResult.apply(adapter, args);
        args[2] = decide;
        if (writes) { adapter.saveResult = saveResult; await elsewhere(id, {}, files); }
        return saveResult.apply(adapter, args);
      };
      return outcome(() => storage.deleteScan(archiveKey, shown(id), 'x-1'));
    }, { id, files });
    expect(await typing('a', { [A]: { back: 'To Eva, pier' }, 'x-1': { back: 'Pier', printSize: '10 × 15 cm' } })).toBe('done');
    const expected = { [A]: { ...FILES.a, back: 'To Eva, pier', printSize: '10 × 15 cm' } };
    expect([await shownFiles(page, 'a'), await detailsOf(page, 'a')]).toEqual([expected, expected]);
  });

  test(`a scan is deleted also when its file details cannot be removed (${kind})`, async ({ page }) => {
    const warnings = warningsOf(page);
    await open(page, kind, withFiles());
    expect(await act(page, "storage.deleteScan(archiveKey, shown('a'), 'x-1')", ['changeFileDetails', 'before', 1])).toBe('done');
    const { a } = await look(page);
    expect(a.otherScans ?? []).toEqual([]);
    expect(a.fileDetails).toEqual({ [A]: FILES.a, 'x-1': FILES.x });
    expect(warnings).toHaveLength(1);
  });
}

for (const refused of [false, true]) test(`cloud: scans change while the file details ${refused ? 'are refused, and nothing unseen is deleted' : 'are only missing from the list, as usual'}`, async ({ page }) => {
  const warnings = warningsOf(page), photos = withTinyScan();
  const { server, records } = await open(page, 'cloud', { ...photos, c: { fileName: 'c.tif', otherScans: photos.a.otherScans, fileDetails: { 'c-legacy-v1': { fileName: 'c.tif' }, 'x-1': FILES.x } } });
  server.deniedLists.push('photoFiles');
  if (refused) server.deniedRecords.push('photoFiles');
  const before = structuredClone(records.photoFiles), written = server.written.length;
  await look(page);
  expect(await act(page, TURN)).toBe('done');
  const turned = records.photos.b.originalRevision;
  expect(turned).not.toBe('legacy-v1');
  expect(await act(page, SEPARATE)).toBe('done');
  expect(await act(page, "storage.deleteScan(archiveKey, shown('c'), 'x-1')")).toBe('done');
  expect(await act(page, JOIN)).toBe('done');
  expect(Object.keys(records.photos).sort()).toEqual(['a', 'c', 'own']);
  expect(records.photos.a.otherScans.map(({ id }) => id)).toEqual(['x-1', turned]);
  expect(records.photos.c).not.toHaveProperty('otherScans');
  if (refused) {
    expect(records.photoFiles).toEqual(before);
    expect(server.written.slice(written).filter(({ path }) => path.startsWith('photoFiles/'))).toEqual([]);
    expect(await shownFiles(page, 'a')).toBeUndefined();
  } else {
    expect(records.photoFiles).toMatchObject({ a: { scans: { [A]: FILES.a, 'x-1': FILES.x, [turned]: FILES.b } }, own: { scans: { 'x-1': FILES.bx } }, c: { scans: { 'c-legacy-v1': { fileName: 'c.tif' } } } });
    expect(records.photoFiles.c.scans).not.toHaveProperty('x-1');
    // Also those that the page never saw are read and joined.
    expect(records.photoFiles.b).toBeUndefined();
    expect(records.photoFiles.a.scans).toEqual({ [A]: FILES.a, 'x-1': FILES.x, [turned]: FILES.b, 'old~b': FILES.old });
  }
  expect(warnings).toHaveLength(refused ? 2 : 1); // the first one is about the list
});

test('cloud: nothing is changed when copying the file details is refused', async ({ page }) => {
  const { server, records } = await open(page, 'cloud', withTinyScan()), before = structuredClone(records);
  server.refuse = body => body.includes('/photoFiles/');
  for (const work of [TURN, SEPARATE, JOIN]) expect(await act(page, work)).not.toBe('done');
  expect(records.photos).toEqual(before.photos);
  expect(records.photoFiles).toEqual(before.photoFiles);
});

for (const [what, work] of [['turning', TURN], ['joining', JOIN], ['separating', SEPARATE]]) test(`cloud: ${what} has the file details once when the answers about them are lost`, async ({ page }) => {
  const { server, records } = await open(page, 'cloud', what === 'separating' ? withTinyScan() : withFiles());
  let lost = 0;
  server.refuse = body => { if (lost < 2 && body.includes('/photoFiles/') && JSON.parse(body).writes) { lost++; server.loseCommit = 'after'; } return false; };
  expect(await act(page, work)).toBe('done');
  expect(lost).toBe(2);
  const { a, b, own } = records.photoFiles;
  if (what === 'joining') expect([a.scans, b]).toEqual([JOINED, undefined]);
  else if (what === 'turning') expect(b.scans).toEqual({ [records.photos.b.originalRevision]: FILES.b, 'x-1': FILES.bx, old: FILES.old });
  else expect([b.scans, own.scans]).toEqual([{ [B]: FILES.b, old: FILES.old }, { 'x-1': FILES.bx }]);
});

test('cloud: file details of a photo that is gone already are not deleted unseen', async ({ page }) => {
  const { records } = await open(page, 'cloud', withFiles()), files = structuredClone(records.photoFiles);
  delete records.photos.b;
  expect(await act(page, "storage.adapter.deletePhoto('b', { otherId: 'a', readsFiles: true, check: () => true })")).toBe('done');
  expect(records.photoFiles).toEqual(files);
});

for (const kind of KINDS) {
  // The record of the kept photo was not saved, so it has only a leftover copy; or it was, and the other photo could not be deleted.
  for (const [when, fail] of [['its record failed', ['saveResult', 'before']], ['the deletion failed', ['deletePhoto', 'before']]]) test(`file details corrected and cleared after a join of which ${when} are what the joined photo shows (${kind})`, async ({ page }) => {
    await open(page, kind, withFiles({}, { fileDetails: { [B]: { ...FILES.b, back: 'Wrong', path: 'c/b.tif' } } }));
    expect(await act(page, JOIN, fail)).toBe('Test failure');
    await page.evaluate(B => elsewhere('b', {}, { [B]: { back: 'Right', path: undefined, printSize: '10 × 15 cm', printSizeCalculated: undefined } }), B);
    await look(page);
    expect(await act(page, JOIN)).toBe('done');
    const { printSizeCalculated: _, ...corrected } = { ...FILES.b, back: 'Right', printSize: '10 × 15 cm' }, expected = { [A]: FILES.a, 'x-1': FILES.x, [B]: corrected };
    expect([await shownFiles(page, 'a'), await detailsOf(page, 'a')]).toEqual([expected, expected]);
  });

  test(`a scan that comes back brings its present file details, not those that could not be removed (${kind})`, async ({ page }) => {
    await open(page, kind, withTinyScan());
    expect(await act(page, SEPARATE, ['changeFileDetails', 'before', 1])).toBe('done');
    expect((await detailsOf(page, 'b'))['x-1']).toEqual(FILES.bx);
    await page.evaluate(() => elsewhere('own', {}, { 'x-1': { comment: undefined, back: 'Right' } }));
    await look(page);
    expect(await act(page, JOIN.replace("'a'", "'b'").replace("shown('b'), match", "shown('own'), match"))).toBe('done');
    expect(await detailsOf(page, 'b')).toEqual({ [B]: FILES.b, 'x-1': { fileName: 'x.tif', back: 'Right' }, old: FILES.old });
  });

  test(`file details corrected after an interrupted separation go to the photo of its own (${kind})`, async ({ page }) => {
    await open(page, kind, withTinyScan());
    expect(await act(page, SEPARATE, ['saveResult', 'before'])).toBe('Test failure');
    await page.evaluate(() => elsewhere('b', {}, { 'x-1': { comment: 'Pier 1976' } }));
    await look(page);
    expect(await act(page, SEPARATE)).toBe('done');
    expect([await detailsOf(page, 'own'), await detailsOf(page, 'b')]).toEqual([{ 'x-1': { ...FILES.bx, comment: 'Pier 1976' } }, { [B]: FILES.b, old: FILES.old }]);
    expect(await shownFiles(page, 'own')).toEqual({ 'x-1': { ...FILES.bx, comment: 'Pier 1976' } });
  });

  test(`"Delete scan" also takes what another photo said about it (${kind})`, async ({ page }) => {
    await open(page, kind, withFiles({ fileDetails: { [A]: FILES.a, 'x-1': FILES.x, 'x-1~c': FILES.bx, 'x-10~c': FILES.old } }));
    expect(await act(page, "storage.deleteScan(archiveKey, shown('a'), 'x-1')")).toBe('done');
    expect([await shownFiles(page, 'a'), await detailsOf(page, 'a')]).toEqual(Array(2).fill({ [A]: FILES.a, 'x-10~c': FILES.old }));
  });

  test(`a detail typed for a scan that another device turned is refused, and nothing is stored (${kind})`, async ({ page }) => {
    await open(page, kind, withFiles());
    const type = fields => page.evaluate(({ B, fields }) => outcome(() => storage.savePhoto({ ...known, ...fields, fileDetails: { ...known.fileDetails, [B]: { ...known.fileDetails[B], back: 'Too late' } } }, known)), { B, fields });
    await page.evaluate(async () => {
      window.known = shown('b');
      await storage.rotatePhoto(known, 1);
      storage.thumbnailCache(storage.adapter).set('b', { source: known.originalUrl, photo: known }); // as on a page that did not notice
    });
    const turned = async () => { const { photos } = { photos: await page.evaluate(async () => storage.adapter.loadPhotos()) }; return photos.find(({ id }) => id === 'b'); };
    const before = await turned();
    expect(await type({})).toBe('PhotoChangedElsewhere');
    expect((await turned()).fileDetails).toEqual(before.fileDetails);
    // Of a scan that it still has, it is saved.
    expect(await page.evaluate(() => outcome(() => storage.savePhoto({ ...known, fileDetails: { ...known.fileDetails, 'x-1': { ...known.fileDetails['x-1'], back: 'Pier' } } }, known)))).toBe('done');
    expect((await turned()).fileDetails).toEqual({ ...before.fileDetails, 'x-1': { ...FILES.bx, back: 'Pier' } });
  });
}

for (const [what, work] of [['turning', TURN], ['joining', JOIN], ['separating', SEPARATE], ['deleting', DELETE]]) {
  for (const list of ['cut', 'read']) test(`cloud: ${what} stops before anything is changed when the file details cannot be reached (their list was ${list})`, async ({ page }) => {
    const { server, records } = await open(page, 'cloud', withTinyScan());
    if (list === 'cut') { server.listed = collection => collection === 'photoFiles'; await page.evaluate(() => storage.loadPhotos()); server.listed = null; expect(await page.evaluate(() => storage.fileDetailsUnavailable())).toBe(true); }
    const before = structuredClone(records), files = [...server.files], written = server.written.length;
    server.cutRecords.push('photoFiles');
    expect(await act(page, work)).toBe('PictureUnavailable');
    expect(records).toEqual(before);
    expect([...server.files]).toEqual(files);
    expect(server.written.slice(written)).toEqual([]);
    server.cutRecords.length = 0;
    expect(await act(page, work)).toBe('done');
    if (what === 'deleting') expect(records.photoFiles.a.scans).toEqual({ [A]: FILES.a });
    else expect(Object.values(records.photoFiles[{ turning: 'b', joining: 'a', separating: 'own' }[what]].scans)).toContainEqual(what === 'separating' ? FILES.bx : FILES.b);
  });

  test(`cloud: ${what} goes on without file details when the rules refuse them`, async ({ page }) => {
    const warnings = warningsOf(page), { server, records } = await open(page, 'cloud', withTinyScan()), files = structuredClone(records.photoFiles);
    server.deniedLists.push('photoFiles'); server.deniedRecords.push('photoFiles');
    await look(page);
    expect(await act(page, work)).toBe('done');
    expect(records.photoFiles).toEqual(files);
    expect(warnings).toHaveLength(2); // the first one is about the list
  });
}

for (const kind of KINDS) test(`a join is done also when the marks of what was copied cannot be removed (${kind})`, async ({ page }) => {
  const warnings = warningsOf(page);
  await open(page, kind, withFiles());
  expect(await act(page, JOIN, ['changeFileDetails', 'before', 2])).toBe('done');
  expect(warnings).toHaveLength(1);
  const { a, b } = await look(page);
  expect(b).toBeUndefined();
  expect(a.fileDetails).toMatchObject(JOINED);
});

test('cloud: separating reads the file details, and stores them together with the new photo', async ({ page }) => {
  const { server, records } = await open(page, 'cloud', withTinyScan());
  expect(await act(page, SEPARATE, ['savePhoto', 'before'])).toBe('Test failure');
  expect(records.photoFiles.own).toBeUndefined();
  expect(server.written.filter(({ path }) => path === 'photoFiles/own')).toEqual([]);
});

test('cloud: file details typed just before the deletion stop a join, too, when only their list was refused', async ({ page }) => {
  const { server, records } = await open(page, 'cloud', withFiles({}, { fileDetails: { [B]: FILES.b } }));
  server.deniedLists.push('photoFiles');
  await look(page);
  await page.evaluate(() => { const { adapter } = storage, { deletePhoto } = adapter; adapter.deletePhoto = async (...args) => { adapter.deletePhoto = deletePhoto; await go; return deletePhoto.apply(adapter, args); }; window.go = new Promise(resolve => { window.proceed = resolve; }); window.result = null; });
  await page.evaluate(work => { outcome(() => new Function('match', `return ${work}`)({ similarity: 0.9, outer: 'first', frame: { x: 0, y: 0, width: 100, height: 100 } })).then(result => { window.result = result; }); }, JOIN);
  await expect.poll(() => records.photoFiles.a.scans[B]).toEqual(FILES.b);
  await expect.poll(() => page.evaluate(() => Object.keys(storage.adapter).length > 0 && storage.adapter.deletePhoto.toString().includes('await go'))).toBe(false);
  records.photoFiles.b.scans[B].back = 'Just now';
  await page.evaluate(() => proceed());
  await expect.poll(() => page.evaluate(() => result)).toBe('PhotoChangedElsewhere');
  expect(records.photos.b).toBeDefined();
  expect(await act(page, JOIN)).toBe('done');
  expect(records.photoFiles.a.scans[B]).toEqual({ ...FILES.b, back: 'Just now' });
  expect(records.photoFiles.b).toBeUndefined();
});

for (const kind of KINDS) test(`a photo that is gone stops everything while something typed in it is not saved (${kind})`, async ({ page }) => {
  await open(page, kind, withFiles());
  const join = more => page.evaluate(({ more, B, match }) => outcome(async () => {
    const known = window.b, typed = more.back ? { ...known, fileDetails: { ...known.fileDetails, [B]: { ...known.fileDetails[B], back: more.back } } } : { ...known, ...more };
    await storage.joinPhotos(archiveKey, shown('a'), typed, match, { fields: {}, faces: {} }, async () => {}, [shown('a'), known]).catch(error => { window.unsaved = Boolean(error.unsaved); throw error; });
  }), { more, B, match: SAME });
  await page.evaluate(() => { window.b = shown('b'); window.unsaved = undefined; });
  expect(await act(page, JOIN)).toBe('done'); // as on another device
  const before = await look(page);
  expect([await join({ back: 'Typed' }), await page.evaluate(() => unsaved)]).toEqual(['PhotoChangedElsewhere', false]);
  // What is no file text waits nowhere, so the page has to know.
  expect([await join({ description: 'Typed' }), await page.evaluate(() => unsaved)]).toEqual(['PhotoChangedElsewhere', true]);
  expect(await join({})).toBe('done');
  expect(await look(page)).toEqual(before);
});

test('browser: what is typed just now is not taken for the same words at another scan', async ({ page }) => {
  await open(page, 'browser', withFiles({ fileDetails: { [A]: { back: 'Lake' } } }, { fileDetails: {} }));
  expect(await page.evaluate(({ work, B, match }) => {
    const { adapter } = storage, { deletePhoto } = adapter;
    adapter.deletePhoto = async (...args) => { adapter.deletePhoto = deletePhoto; await elsewhere('b', {}, { [B]: { back: 'Lake' } }); return deletePhoto.apply(adapter, args); };
    return outcome(() => new Function('match', `return ${work}`)(match));
  }, { work: JOIN, B, match: SAME })).toBe('PhotoChangedElsewhere');
  expect(await act(page, JOIN)).toBe('done');
  expect(await detailsOf(page, 'a')).toEqual({ [A]: { back: 'Lake' }, [B]: { back: 'Lake' } });
});

const joining = (kept, removed) => `storage.joinPhotos(archiveKey, shown('${kept}'), shown('${removed}'), match, { fields: {}, faces: {} }, async () => {})`;
const ofX = (more = {}) => ({ otherScans: [{ id: 'x-1', originalUrl: TINY, fileName: 'x.tif', width: 1, height: 1 }], uploadDate: 1, ...more });
const texts = photos => Object.values(photos).flatMap(({ fileDetails = {} }) => Object.values(said(fileDetails)).map(({ back }) => back));

for (const kind of KINDS) {
  test(`what a failed join copied is not trusted once another photo brought the scan (${kind})`, async ({ page }) => {
    await open(page, kind, { a: { fileName: 'a.tif', uploadDate: 1 }, b: ofX({ fileName: 'b.tif', fileDetails: { 'x-1': { back: 'Of b' } } }), own: ofX({ fileName: 'own.tif', fileDetails: { 'x-1': { back: 'Of own' } } }) });
    expect(await act(page, joining('a', 'b'), ['saveResult', 'before'])).toBe('Test failure');
    await look(page);
    expect(await act(page, joining('a', 'own'))).toBe('done');
    await look(page);
    expect(await act(page, joining('a', 'b'))).toBe('done');
    const { a, b, own } = await look(page);
    expect([b, own]).toEqual([undefined, undefined]);
    expect(a.fileDetails).toEqual({ 'x-1': { back: 'Of own' }, 'x-1~b': { back: 'Of b' } });
  });

  test(`what an unfinished separation copied is not trusted once another photo brought the scan back (${kind})`, async ({ page }) => {
    await open(page, kind, { b: ofX({ fileName: 'b.tif', fileDetails: { 'x-1': { back: 'First' } } }), c: ofX({ fileName: 'c.tif', fileDetails: { 'x-1': { back: 'Of c' } } }) });
    expect(await act(page, SEPARATE, ['changeFileDetails', 'before', 1])).toBe('done');
    await look(page);
    expect(await act(page, joining('b', 'c'))).toBe('done');
    await look(page);
    expect(await act(page, SEPARATE)).toBe('done');
    const { b, own } = await look(page);
    expect(own.fileDetails).toEqual({ 'x-1': { back: 'First' }, 'x-1~b': { back: 'Of c' } });
    expect(b.fileDetails ?? {}).toEqual({});
  });

  test(`nor when the photo made of the scan lost it and got it again (${kind})`, async ({ page }) => {
    await open(page, kind, { b: ofX({ fileName: 'b.tif', fileDetails: { 'x-1': { back: 'First' } } }), c: ofX({ fileName: 'c.tif', fileDetails: { 'x-1': { back: 'Of c' } } }) });
    expect(await act(page, SEPARATE, ['saveResult', 'before'])).toBe('Test failure');
    await look(page);
    expect(await act(page, "storage.rotatePhoto(shown('own'), 1)")).toBe('done');
    expect(await act(page, joining('own', 'c'))).toBe('done');
    expect(await act(page, "storage.showScan(archiveKey, shown('own'), 'x-1', match)")).toBe('done');
    expect(await act(page, SEPARATE)).toBe('done');
    const photos = await look(page);
    expect(texts(photos)).toEqual(expect.arrayContaining(['First', 'Of c']));
    expect(photos.own.fileDetails).toMatchObject({ 'x-1': { back: 'Of c' }, 'x-1~b': { back: 'First' } });
  });

  test(`what another photo said about a scan is renamed together with it (${kind})`, async ({ page }) => {
    const second = { back: 'Of c' }, more = { [`${B}~c`]: second, 'x-1~c': second };
    const photos = withFiles({}, { ...withTinyScan().b, fileDetails: { ...withFiles().b.fileDetails, ...more, 'x-1~gone~x-1~base': FILES.old, [`${B}~gone~x~base`]: FILES.old } });
    await open(page, kind, photos);
    expect(await act(page, TURN)).toBe('done');
    const { b } = await look(page), turned = b.originalRevision;
    expect(b.fileDetails).toEqual({ [turned]: FILES.b, [`${turned}~c`]: second, 'x-1': FILES.bx, 'x-1~c': second, 'x-1~gone~x-1~base': FILES.old, old: FILES.old });
    expect(await act(page, SEPARATE)).toBe('done');
    expect(await detailsOf(page, 'own')).toEqual({ 'x-1': FILES.bx, 'x-1~c': second });
    expect(await detailsOf(page, 'b')).toEqual({ [turned]: FILES.b, [`${turned}~c`]: second, old: FILES.old });
  });

  test(`a join renames what others said about a scan that gets another name (${kind})`, async ({ page }) => {
    await open(page, kind, withFiles({}, { fileDetails: { 'x-1': FILES.bx, 'x-1~c': { back: 'Of c' } } }));
    expect(await act(page, JOIN)).toBe('done');
    expect(await detailsOf(page, 'a')).toEqual({ [A]: FILES.a, 'x-1': FILES.x, 'x-1-b': FILES.bx, 'x-1-b~c~b': { back: 'Of c' } });
  });
}

/** Does `work`, and right after the first time that `step` is done, another device types this. Its last step, which moves the details, fails. */
const typedOnTheWay = (page, work, step, id, files) => page.evaluate(({ work, step, id, files, match }) => {
  const { adapter } = storage, original = adapter[step];
  adapter[step] = async (...args) => { adapter[step] = original; const result = await original.apply(adapter, args); await elsewhere(id, {}, files); failOnce('changeFileDetails', 'before'); return result; };
  return outcome(() => new Function('match', `return ${work}`)(match));
}, { work, step, id, files, match: SAME });

for (const kind of KINDS) {
  for (const [what, work, step, scan] of [['turn', TURN, 'changeFileDetails', B], ['separation', SEPARATE, 'savePhoto', 'x-1']]) test(`a text typed elsewhere during a ${what} that broke off is there when another photo brings the scan back (${kind})`, async ({ page }) => {
    const again = ofX({ fileName: 'c.tif', fileDetails: { [scan]: { back: 'Of c' } } });
    again.otherScans[0].id = scan;
    await open(page, kind, { b: ofX({ fileName: 'b.tif', fileDetails: { [scan]: { back: 'First' } } }), c: again });
    expect(await typedOnTheWay(page, work, step, 'b', { [scan]: { back: 'Just now' } })).toBe('done');
    await look(page);
    expect(await act(page, joining('b', 'c'))).toBe('done');
    expect(await detailsOf(page, 'b')).toMatchObject({ [scan]: { back: 'Of c' }, [`${scan}~b`]: { back: 'Just now' } });
  });

  test(`what another photo said about a scan goes along also when the last step fails (${kind})`, async ({ page }) => {
    const second = { back: 'Of c' }, last = ['changeFileDetails', 'before', 1];
    await open(page, kind, withFiles({}, { ...withTinyScan().b, fileDetails: { [B]: FILES.b, [`${B}~c`]: second, 'x-1~c': second } }));
    expect(await act(page, TURN, last)).toBe('done');
    const { b } = await look(page);
    expect(b.fileDetails).toMatchObject({ [b.originalRevision]: FILES.b, [`${b.originalRevision}~c`]: second });
    // The scan has no details of its own.
    expect(await act(page, SEPARATE, last)).toBe('done');
    expect(await detailsOf(page, 'own')).toEqual({ 'x-1~c': second });
  });

  for (const id of ['a', 'b']) {
    test(`joining saves first what could not be saved in ${id === 'a' ? 'the kept' : 'the other'} photo, or does not start (${kind})`, async ({ page }) => {
      await open(page, kind, withFiles());
      const scan = id === 'a' ? A : B, before = await look(page);
      const joinEdited = fail => page.evaluate(({ id, scan, match, fail }) => {
        if (fail) failOnce('savePhoto', 'before');
        const edited = { ...shown(id), ...(fail ? {} : { location: 'Nitra' }), fileDetails: { ...shown(id).fileDetails, [scan]: { ...shown(id).fileDetails[scan], back: 'Not saved yet' } } };
        return outcome(() => storage.joinPhotos(archiveKey, id === 'a' ? edited : shown('a'), id === 'b' ? edited : shown('b'), match, { fields: {}, faces: {} }, async () => {}));
      }, { id, scan, match: SAME, fail });
      expect(await joinEdited(true)).toBe('Test failure');
      expect(await look(page)).toEqual(before);
      expect(await joinEdited()).toBe('done');
      const { a, b } = await look(page);
      expect(b).toBeUndefined();
      expect(a).toMatchObject({ location: 'Nitra', fileDetails: { [scan]: { ...before[id].fileDetails[scan], back: 'Not saved yet' } } });
    });
  }

  for (const [what, work] of [['adding', "storage.addScan(archiveKey, shown('b'), { dataUrl: picture('better'), fileName: 'better.tif' }, match)"], ['showing', "storage.showScan(archiveKey, shown('b'), 'x-1', match)"], ['separating', SEPARATE], ['deleting', "storage.deleteScan(archiveKey, shown('b'), 'x-1')"], ['joining', JOIN], ['joining the other way round', joining('b', 'a')]]) {
    test(`${what} does not undo what the page has not shown yet (${kind})`, async ({ page }) => {
      await open(page, kind, withTinyScan());
      // One is read again, the other is a write of the app's own. Both are ahead of the action, which has the photo from before.
      const results = await page.evaluate(async ({ work, match, B }) => {
        await elsewhere('b', {}, { [B]: { back: 'From elsewhere' } });
        const read = storage.refreshPhoto('b');
        await Promise.resolve(); await Promise.resolve();
        const result = storage.saveAiResult(archiveKey, 'b', null, stored => ({ ...stored, description: 'By the app' }));
        return Promise.all([outcome(() => new Function('match', `return ${work}`)(match)), read.then(() => 'read'), result.then(() => 'saved')]);
      }, { work, match: SAME, B });
      expect(results).toEqual(['PhotoChangedElsewhere', 'read', 'saved']);
      expect((await look(page)).b).toMatchObject({ description: 'By the app', fileDetails: { [B]: { ...FILES.b, back: 'From elsewhere' } } });
      // Only the text on the back is no reason to stop.
      await page.evaluate(B => elsewhere('b', {}, { [B]: { back: 'Once more' } }), B);
      expect(await page.evaluate(({ work, match }) => { const read = storage.refreshPhoto('b'); return Promise.all([outcome(() => new Function('match', `return ${work}`)(match)), read]).then(([result]) => result); }, { work, match: SAME })).toBe('done');
      const photos = await look(page);
      expect((photos.b ?? photos.a).fileDetails[B].back).toBe('Once more');
    });
  }
}
