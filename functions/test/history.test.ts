import { beforeEach, describe, expect, it } from 'vitest';
import { historyEntries, historyObjects } from '../../utils/history';
import { catchUp, recordChange, startHistory } from '../src/history';

const EVA = { changedBy: 'eva@example.com', changedVia: 'app' }, CLAUDE = { changedBy: 'eva@example.com', changedVia: 'claude' };
const photo = { id: 'p1', fileName: 'a.jpg', description: 'Wedding', dateOfPhoto: '1950', people: [], faceTags: [], thumbnailUrl: 't1' };
const person = (id: string, extra = {}) => ({ id, name: id.toUpperCase(), ...extra });

describe('what goes into the history', () => {
  it('a changed date: one entry with the old and the new value', () => {
    expect(historyEntries('photos/p1', photo, { ...photo, dateOfPhoto: '1953', ...EVA })).toEqual([{
      kind: 'photo', targetId: 'p1', label: 'Wedding', targets: ['photo:p1'], action: 'changed', by: 'eva@example.com', via: 'app',
      changes: [{ field: 'dateOfPhoto', before: '1950', after: '1953' }],
      record: { id: 'p1', fileName: 'a.jpg', description: 'Wedding', dateOfPhoto: '1953', people: [], faceTags: [] },
    }]);
  });

  it('nothing for previews, search data, who saved it or the mark before a deletion', () => {
    expect(historyEntries('photos/p1', photo, { ...photo, thumbnailUrl: 't2', serverAnalysis: { attempts: 1 }, faceRecognition: {}, similarityIndex: {}, duplicateCheck: {}, taggedAt: { x: 1 }, isRestoring: false, deletingBy: 'x', ...EVA })).toEqual([]);
    expect(historyEntries('photos/p1', { ...photo, location: { b: 1, a: [1] } }, { ...photo, location: { a: [1], b: 1 } })).toEqual([]); // in any order
    expect(historyEntries('photoIndexes/p1', undefined, { x: 1 })).toEqual([]);
    expect(historyEntries('members/eva@example.com', { role: 'editor', personId: 'a' }, { role: 'editor', personId: 'a', lastSeenAt: 5 })).toEqual([]);
  });

  it('details inside others are named one by one', () => {
    const [entry] = historyEntries('photos/p1', { ...photo, unconfirmed: { date: true } }, { ...photo, unconfirmed: { location: true }, ...CLAUDE });
    expect(entry).toMatchObject({ via: 'claude', changes: [{ field: 'unconfirmed.date', before: true }, { field: 'unconfirmed.location', after: true }] });
    expect(entry.changes[0]).not.toHaveProperty('after'); // Firestore takes no undefined
  });

  it('a deleted photo keeps its details, and who deleted it', () => {
    expect(historyEntries('photos/p1', { ...photo, ...CLAUDE, deletingBy: 'filip@example.com' }, undefined)).toEqual([expect.objectContaining({
      action: 'deleted', by: 'filip@example.com', label: 'Wedding', record: expect.objectContaining({ dateOfPhoto: '1950' }), changes: [] })]);
    expect(historyEntries('photos/p1', { ...photo, ...EVA }, undefined)[0]).toMatchObject({ by: null, via: 'unknown' }); // the last editor is not who deleted it
  });

  it('joining two photos: the kept one changed, the other one was deleted; a new link of a scan is nothing', () => {
    const link = (token: string) => `https://firebasestorage.googleapis.com/v0/b/demo.app/o/photos%2Fp1%2Foriginal-scan-1?alt=media&token=${token}`;
    const scan = (token: string) => ({ id: 's1', fileName: 'b.jpg', width: 8, height: 6, originalUrl: link(token) }), other = { ...photo, id: 'p2', fileName: 'b.jpg' };
    const joined = { ...photo, otherScans: [scan('a')], mergedIds: ['p2'], ...EVA };
    const entries = [...historyEntries('photos/p1', photo, joined), ...historyEntries('photos/p2', other, { ...other, ...EVA, deletingBy: 'eva@example.com' }), ...historyEntries('photos/p2', { ...other, ...EVA, deletingBy: 'eva@example.com' }, undefined)];
    expect(entries).toMatchObject([{ targetId: 'p1', action: 'changed', by: 'eva@example.com', changes: [{ field: 'mergedIds', after: ['p2'] }, { field: 'otherScans', after: [{ fileName: 'b.jpg' }] }] }, { targetId: 'p2', action: 'deleted', by: 'eva@example.com' }]);
    expect(historyEntries('photos/p1', joined, { ...joined, otherScans: [scan('z')] })).toEqual([]);
    expect(historyEntries('photos/p1', joined, { ...joined, otherScans: [{ ...scan('a'), originalUrl: link('a').replace('scan-1', 'scan-2') }] })).toHaveLength(1);
  });

  it('a photo or document without a name is called by its file', () => {
    expect(historyEntries('photos/p1', undefined, { ...photo, description: '' })[0]).toMatchObject({ action: 'created', label: 'a.jpg', by: null, via: 'unknown' });
    expect(historyEntries('documents/d1', undefined, { id: 'd1', name: '', pages: [{ fileName: 'b.jpg' }] })[0]).toMatchObject({ kind: 'document', label: 'b.jpg' });
  });

  it('one save of the tree: an entry for each person and family that changed', () => {
    const before = { rootId: 'a', people: [person('a'), person('b'), person('x')], families: [{ id: 'f', parentIds: ['a', 'b'], childIds: [] }] };
    const after = { rootId: 'a', people: [person('a', { name: 'Anna' }), person('b'), person('x'), person('c')], families: [{ id: 'f', parentIds: ['a', 'b'], childIds: ['c'] }], ...EVA };
    const entries = historyEntries('archive/familyTree', before, after);
    expect(entries.map(({ kind, targetId, action, label }) => [kind, targetId, action, label])).toEqual([
      ['person', 'a', 'changed', 'Anna'], ['person', 'c', 'created', 'C'], ['family', 'f', 'changed', 'Anna, B, C']]);
    expect(entries[2].targets).toEqual(['family:f', 'person:a', 'person:b', 'person:c']);
    const [gone] = historyEntries('archive/familyTree', after, { ...after, families: [] });
    expect(gone).toMatchObject({ kind: 'family', action: 'deleted', by: 'eva@example.com', label: 'Anna, B, C', targets: ['family:f', 'person:a', 'person:b', 'person:c'] });
  });

  it('a new starting person is noted too', () => {
    const tree = { rootId: 'a', people: [person('a'), person('b')], families: [] };
    expect(historyEntries('archive/familyTree', tree, { ...tree, rootId: 'b' })).toEqual([expect.objectContaining({ kind: 'family', targetId: 'tree', targets: ['person:a', 'person:b'], changes: [{ field: 'rootId', before: 'a', after: 'b' }] })]);
  });

  it('AI keys never get into it, only that one changed', () => {
    const settings = (keys: object) => ({ ai: { keys, captionProvider: 'claude' } });
    const entries = historyEntries('archive/settings', settings({ gemini: 'old-secret', fal: 'f-secret' }), { ...settings({ gemini: 'new-secret', claude: 'c-secret' }), ...EVA });
    expect(entries[0].changes).toEqual([{ field: 'ai.keys.claude', after: 'set' }, { field: 'ai.keys.fal', before: 'set' }, { field: 'ai.keys.gemini', before: 'set', after: 'set' }]);
    expect(entries[0].record).toEqual({ ai: { keys: { gemini: 'set', claude: 'set' }, captionProvider: 'claude' } });
    expect(JSON.stringify(entries)).not.toContain('secret');
  });

  it('suggestions: whoever sends, decides or withdraws, shown at the photo as well', () => {
    const sent = { id: 's1', kind: 'photo', targetId: 'p1', field: 'date', value: '1951', by: 'jan@example.com', status: 'waiting' };
    expect(historyEntries('suggestions/s1', undefined, sent)[0]).toMatchObject({ kind: 'suggestion', by: 'jan@example.com', via: 'app', label: '1951', targets: ['suggestion:s1', 'photo:p1'] });
    expect(historyEntries('suggestions/s1', sent, { ...sent, status: 'confirmed', decidedBy: 'eva@example.com', decidedAt: 5 })[0]).toMatchObject({ by: 'eva@example.com', action: 'changed', targets: ['suggestion:s1', 'photo:p1'] });
    expect(historyEntries('suggestions/s1', sent, undefined)[0]).toMatchObject({ by: 'jan@example.com', action: 'deleted' });
  });

  it('internal notes, shown at their photo; moving them out of it is no change', () => {
    expect(historyEntries('photoNotes/p1', { notes: 'Album 3' }, { notes: 'Album 4', ...EVA })).toEqual([{ kind: 'notes', targetId: 'photo:p1', label: 'Album 4', targets: ['photo:p1'], action: 'changed', by: 'eva@example.com', via: 'app',
      changes: [{ field: 'notes', before: 'Album 3', after: 'Album 4' }], record: { notes: 'Album 4', kind: 'photo', targetId: 'p1' } }]);
    expect(historyEntries('documentNotes/d1', undefined, { notes: 'Attic', ...EVA })).toMatchObject([{ kind: 'notes', targets: ['document:d1'], action: 'created' }]);
    expect(historyEntries('photos/p1', { ...photo, notes: 'Album 3' }, { ...photo, changedVia: 'script' })).toEqual([]);
    expect(historyEntries('photoNotes/p1', undefined, { notes: 'Album 3', changedVia: 'script' })).toEqual([]);
  });

  it('file details, shown at their photo, each detail of each scan on its own', () => {
    const record = (comment: string) => ({ scans: { s: { comment } } });
    expect(historyObjects('photoFiles/p', record('x'))).toEqual([{ kind: 'file', targetId: 'p', label: 'p', targets: ['photo:p'], record: { ...record('x'), kind: 'photo', targetId: 'p' } }]);
    expect(historyEntries('photoFiles/p', record('x'), { ...record('y'), ...EVA })).toMatchObject([{ kind: 'file', action: 'changed', by: 'eva@example.com', changes: [{ field: 'scans.s.comment', before: 'x', after: 'y' }] }]);
  });

  it('what a join keeps for itself until it is done is no file detail', () => {
    const own = { s: { comment: 'x' } }, marked = { scans: { ...own, 's~b~s~base': { comment: 'x' } } };
    expect(historyObjects('photoFiles/p', marked)).toEqual(historyObjects('photoFiles/p', { scans: own }));
    expect(historyEntries('photoFiles/p', { scans: own }, { ...marked, ...EVA })).toEqual([]);
    expect(historyEntries('photoFiles/p', marked, { scans: own, ...EVA })).toEqual([]);
    const base = { scans: { 's~b~s~base': { comment: 'x' } } }, empty = { scans: {} };
    for (const [before, after] of [[undefined, base], [base, empty], [empty, base], [undefined, empty], [empty, {}]]) expect(historyEntries('photoFiles/p', before, { ...after, ...EVA })).toEqual([]);
    expect(historyObjects('photoFiles/p', empty)).toEqual([]);
    // Details that somebody cleared are not nothing.
    for (const after of [empty, base]) expect(historyEntries('photoFiles/p', { scans: own }, { ...after, ...EVA })).toEqual([expect.objectContaining({ kind: 'file', action: 'deleted', record: expect.objectContaining({ scans: own }) })]);
  });

  it('suggestions of the AI for the tree, and people with access', () => {
    const suggestion = { id: 't1', kind: 'relative', personId: 'a', name: 'New Person' };
    expect(historyEntries('archive/treeSuggestions', { suggestions: [] }, { suggestions: [suggestion], ...CLAUDE })).toEqual([expect.objectContaining({ kind: 'treeSuggestion', targetId: 't1', action: 'created', label: 'New Person', targets: ['treeSuggestion:t1', 'person:a'], via: 'claude' })]);
    expect(historyEntries('members/jan@example.com', { role: 'relative', personId: 'a' }, { role: 'editor', personId: 'a', changedBy: 'server', changedVia: 'script' })[0])
      .toMatchObject({ kind: 'member', targetId: 'jan@example.com', label: 'jan@example.com', by: null, via: 'script', changes: [{ field: 'role', before: 'relative', after: 'editor' }] });
  });
});

/** Just enough of Firestore for these tests. In CI they run on the emulator instead. */
const memory = () => {
  const records = new Map<string, { data: any; time: number }>();
  let clock = 1_700_000_000_000;
  const stamp = (time: number) => ({ seconds: Math.floor(time / 1000), nanoseconds: time % 1000 * 1e6, toMillis: () => time });
  const doc = (path: string): any => ({ path, id: path.split('/').at(-1), get: async () => snapshot(path),
    set: async (data: any) => { records.set(path, { data: structuredClone(data), time: clock += 1000 }); }, delete: async () => { records.delete(path); } });
  const snapshot = (path: string) => { const found = records.get(path); return { id: path.split('/').at(-1), ref: doc(path), exists: Boolean(found), data: () => structuredClone(found?.data), updateTime: found && stamp(found.time) }; };
  return { doc, collection: (name: string) => ({ doc: (id: string) => doc(`${name}/${id}`), get: async () => ({ docs: [...records.keys()].filter(path => path.startsWith(`${name}/`)).map(snapshot) }) }),
    runTransaction: async (body: any) => { const later: (() => void)[] = []; const result = await body({ getAll: async (...refs: any[]) => refs.map(ref => snapshot(ref.path)),
      create: (ref: any, data: any) => { if (records.has(ref.path)) throw new Error('exists'); JSON.stringify(data, (_k, value) => { if (value === undefined) throw new Error('undefined'); return value; }); later.push(() => void ref.set(data)); }, set: (ref: any, data: any) => later.push(() => void ref.set(data)) }); later.forEach(run => run()); return result; } };
};
const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

describe(`keeping it (${emulated ? 'emulator' : 'in memory'})`, () => {
  let db: any;
  beforeEach(async () => {
    if (!emulated) { db = memory(); return; }
    const [{ initializeApp, getApps }, { getFirestore }] = await Promise.all([import('firebase-admin/app'), import('firebase-admin/firestore')]);
    db = getFirestore(getApps()[0] ?? initializeApp({ projectId: 'demo-ftb' }));
    for (const name of ['photos', 'documents', 'photoNotes', 'documentNotes', 'photoFiles', 'archive', 'members', 'suggestions', 'history', 'historyHeads']) await db.recursiveDelete(db.collection(name));
  });
  const entries = async () => (await db.collection('history').get()).docs.map((item: any) => item.data()).sort((a: any, b: any) => a.at - b.at);
  /** Saves a record and returns what the trigger would get. */
  const save = async (path: string, data?: object) => {
    const before = await db.doc(path).get();
    if (data) await db.doc(path).set(data); else await db.doc(path).delete();
    const after = await db.doc(path).get();
    return [path, before.data(), after.data(), after.updateTime ?? { ...before.updateTime, seconds: before.updateTime.seconds + 5, toMillis: () => before.updateTime.toMillis() + 5000 }] as const;
  };
  const LATER = Date.now() + 24 * 3600_000;

  it('the same change twice is one entry, with the person of whoever made it', async () => {
    await db.doc('members/eva@example.com').set({ role: 'editor', personId: 'cousin' });
    const change = await save('photos/p1', { ...photo, ...EVA });
    await recordChange(db, ...change); await recordChange(db, ...change);
    expect(await entries()).toEqual([expect.objectContaining({ action: 'created', byPersonId: 'cousin', at: change[3].toMillis() })]);
  });

  it('joining two photos is one entry for each, also for the nightly check', async () => {
    await startHistory(db, { apply: true });
    await recordChange(db, ...await save('photos/p1', { ...photo, ...EVA })); await recordChange(db, ...await save('photos/p2', { ...photo, id: 'p2', ...EVA }));
    await recordChange(db, ...await save('photos/p1', { ...photo, otherScans: [{ id: 's1', fileName: 'b.jpg', width: 8, height: 6, originalUrl: 'x' }], mergedIds: ['p2'], ...EVA }));
    await recordChange(db, ...await save('photos/p2', { ...photo, id: 'p2', ...EVA, deletingBy: 'eva@example.com' }));
    await recordChange(db, ...await save('photos/p2'));
    expect((await entries()).map((entry: any) => [entry.targetId, entry.action])).toEqual([['p1', 'created'], ['p2', 'created'], ['p1', 'changed'], ['p2', 'deleted']]);
    expect(await catchUp(db, LATER)).toBe(0);
  });

  it('two changes recorded the wrong way round keep their order', async () => {
    const first = await save('photos/p1', { ...photo, ...EVA }), second = await save('photos/p1', { ...photo, dateOfPhoto: '1953', ...EVA });
    await recordChange(db, ...second); await recordChange(db, ...first);
    expect((await entries()).map((entry: any) => entry.action)).toEqual(['created', 'changed']);
    await startHistory(db, { apply: true });
    expect(await catchUp(db, LATER)).toBe(0); // knows which one is the newer
  });

  it('the nightly check adds what was missed, once', async () => {
    await startHistory(db, { apply: true });
    await recordChange(db, ...await save('photos/p1', { ...photo, ...EVA }));
    await recordChange(db, ...await save('photos/p2', { ...photo, id: 'p2', ...EVA }));
    await save('photos/p1', { ...photo, dateOfPhoto: '1953', ...EVA });
    await save('photos/p2');
    await save('archive/familyTree', { rootId: 'a', people: [person('a')], families: [], ...EVA });
    expect(await catchUp(db, LATER)).toBe(3);
    const late = (await entries()).filter((entry: any) => entry.late);
    expect(late).toEqual(expect.arrayContaining([
      expect.objectContaining({ targetId: 'p1', action: 'changed', by: 'eva@example.com', changes: [{ field: 'dateOfPhoto', before: '1950', after: '1953' }] }),
      expect.objectContaining({ targetId: 'p2', action: 'deleted', by: null, via: 'unknown', label: 'Wedding', record: expect.objectContaining({ dateOfPhoto: '1950' }) }),
      expect.objectContaining({ kind: 'person', targetId: 'a', action: 'created' })]));
    expect(await catchUp(db, LATER)).toBe(0);
  });

  it('notes that a script moved are not news for the nightly check, but a missed change of them is', async () => {
    await save('photos/p1', { ...photo, notes: 'Album 3', ...EVA });
    await startHistory(db, { apply: true });
    await save('photos/p1', { ...photo, changedVia: 'script' });
    await save('photoNotes/p1', { notes: 'Album 3', changedVia: 'script' });
    const known = async () => (await db.collection('historyHeads').get()).docs.map((item: any) => item.data()).find((head: any) => head.key === 'photo:p1').fingerprint;
    const before = await known();
    expect(await catchUp(db, LATER)).toBe(0);
    expect(await known()).not.toBe(before); // looked up once, not every night
    await save('photoNotes/p1', { notes: 'Album 4', ...EVA });
    expect(await catchUp(db, LATER)).toBe(1);
  });

  it('the nightly check looks at file details too', async () => {
    await startHistory(db, { apply: true });
    await save('photoFiles/p1', { scans: { s: { comment: 'x' } }, ...EVA });
    expect(await catchUp(db, LATER)).toBe(1);
    expect(await entries()).toEqual([expect.objectContaining({ kind: 'file', targetId: 'p1', action: 'created', late: true })]);
  });

  it('leaves alone what was saved just now: its own entry may still come', async () => {
    const change = await save('photos/p1', { ...photo, ...EVA });
    expect(await catchUp(db, change[3].toMillis() + 60_000)).toBe(0);
  });

  it('the nightly check waits until the history was started, or it would call everything new', async () => {
    await save('photos/p1', { ...photo, ...EVA });
    await recordChange(db, ...await save('photos/p2', { ...photo, id: 'p2', ...EVA })); // recording has begun already
    expect(await catchUp(db, LATER)).toBe(0);
    await startHistory(db, { apply: true });
    expect(await catchUp(db, LATER)).toBe(0);
    expect((await entries()).map((entry: any) => [entry.targetId, entry.action]).sort()).toEqual([['p1', 'start'], ['p2', 'created']]);
  });

  it('starts with how everything is, and a tree of 1,000 people fits', async () => {
    const tree = { rootId: 'n0', people: Array.from({ length: 1000 }, (_, i) => person(`n${i}`)), families: [] };
    await save('photos/p1', { ...photo, ...EVA });
    await save('archive/familyTree', tree);
    expect(await startHistory(db, { apply: false })).toMatchObject({ missing: 1001, treeBytes: expect.any(Number) });
    expect(await entries()).toEqual([]);
    await startHistory(db, { apply: true });
    const all = await entries();
    expect(all).toHaveLength(1001);
    expect(new Set(all.map((entry: any) => entry.action))).toEqual(new Set(['start']));
    expect(all.find((entry: any) => entry.kind === 'photo')).toMatchObject({ by: null, via: 'script', changes: [], record: { dateOfPhoto: '1950' } });
    expect((await startHistory(db, { apply: false })).missing).toBe(0);
    await recordChange(db, ...await save('archive/familyTree', { ...tree, people: tree.people.map(item => ({ ...item, living: true })), ...EVA }));
    expect(await entries()).toHaveLength(2001);
  }, 60_000);
});
