// Pages that are in two documents: moving one, and removing one or a whole document without losing the last copy.
import type { ArchiveDocument, DocumentPage } from '../types';
import { IMAGE_FIELDS, isCode, pageImages, PageNotMoved, type DocumentBackend, type DocumentStore } from './documentStorage';
import { deletion } from './members';

type Stored = ArchiveDocument | undefined;
/** Shows a document as it is stored now; undefined when it is gone. */
export type ShowStored = (id: string, stored: Stored) => void;

// The key in a link can be renewed at any time (functions/src/images.ts); the file stays the same.
const fileOf = (reference: string) => reference.replace(/([?&])token=[\w-]+/, '$1');
const filesOf = (pages: DocumentPage[]) => new Set(pages.flatMap(pageImages).map(fileOf));
const sameFiles = (a: DocumentPage, b: DocumentPage) => pageImages(a).map(fileOf).join() === pageImages(b).map(fileOf).join();
/** The images of a page that none of the other pages uses. */
const unusedOf = (page: DocumentPage, others: DocumentPage[]) => { const used = filesOf(others); return pageImages(page).filter(reference => !used.has(fileOf(reference))); };
const pageIn = (record: Stored, pageId: string) => record?.pages?.find(({ id }) => id === pageId);

const sameBytes = async (...images: [Blob, Blob]): Promise<boolean> => {
  const [a, b] = await Promise.all(images.map(async image => new Uint8Array(await image.arrayBuffer())));
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
};
/** Every copy is read again and compared, as the original may be deleted afterwards. */
export const copyImages = async (backend: DocumentBackend, page: DocumentPage, to: string): Promise<DocumentPage> => {
  const copies = new Map<string, string>(), copy = { ...page };
  try {
    for (const field of IMAGE_FIELDS) {
      const reference = page[field];
      if (!reference) continue;
      if (!copies.has(reference)) { // a preview can be the original itself
        const image = await backend.readImage(reference), stored = await backend.putImage(to, `${page.id}_${field.slice(0, -3)}_${crypto.randomUUID()}`, image);
        copies.set(reference, stored);
        if (!await sameBytes(image, await backend.readImage(stored))) throw new Error('A picture was not copied well.');
      }
      copy[field] = copies.get(reference)!;
    }
    return copy;
  } catch (error) {
    await backend.deleteImages(to, [...copies.values()]).catch(() => {});
    throw error;
  }
};

/** The records as they are stored now, all at the same moment. */
const readAll = async (backend: DocumentBackend, [id, ...others]: string[]): Promise<Stored[]> => {
  let records: Stored[] = [];
  const read = new Error('Only reading.');
  try { await backend.changeRecord(id, (...all) => { records = all; throw read; }, others); }
  catch (error) { if (error !== read) throw error; }
  return records;
};
const showAll = async (store: DocumentStore, ids: string[], records: Stored[], show: ShowStored) => {
  for (const [index, id] of ids.entries()) show(id, records[index] && await store.take(records[index]));
};

/** Fails unless `there` can be read and has every picture of `page`. It may have more: an enhanced version made since. */
const checkCopy = async (backend: DocumentBackend, page: DocumentPage | undefined, there: DocumentPage) => {
  for (const field of IMAGE_FIELDS) {
    const copy = there[field] && await backend.readImage(there[field]!);
    if (!page?.[field] || field === 'thumbnailUrl') continue; // the preview follows from the others
    if (!copy || !await sameBytes(await backend.readImage(page[field]!), copy)) throw new PageNotMoved('differs');
  }
};

/** How far a move got. `added`: the other document with the page. `sent`: something was, so a lost answer leaves doubt. */
interface Progress { sent: boolean; added?: ArchiveDocument }
// Moves and deletions of which nobody knows how they ended, until the archive has been read again.
const unsure = new Set<string>();

/** Returns both documents as they are afterwards. `seen`: the page as this device knew it, for when it is removed here already. */
const carryOver = async (backend: DocumentBackend, from: string, pageId: string, to: string, progress: Progress, seen?: DocumentPage): Promise<Stored[]> => {
  let [source, target] = await readAll(backend, [from, to]);
  const page = pageIn(source, pageId);
  let there = pageIn(target, pageId), checked = false;
  if (!target) throw new PageNotMoved('target');
  if (!page && !there) throw new PageNotMoved('gone');
  if (page && source!.pages.length < 2) throw new PageNotMoved('last');

  if (!there) {
    const copy = await backend.copyPage(page!, to);
    // Never what the page there uses: it may have been enhanced between our save and the second try of it.
    const drop = (used: DocumentPage[]) => backend.deleteImages(to, unusedOf(copy, used)).catch(error => console.warn('Could not remove unused copies of a page.', error));
    try {
      ({ after: target } = await backend.changeRecord(to, record => {
        if (!record) throw new PageNotMoved('target');
        // Another tab may have been faster. Or this is the second try of a save whose answer was lost.
        progress.sent = true;
        return pageIn(record, pageId) ? record : { ...record, pages: [...record.pages || [], copy] };
      }));
    } catch (error) {
      if (!progress.sent || !isCode(error)) await drop([]); // otherwise it may have been saved, and the page there needs them
      throw error;
    }
    there = pageIn(target, pageId)!;
    checked = sameFiles(there, copy);
    if (!checked) await drop([there]);
  }
  progress.added = target;
  if (!checked) await checkCopy(backend, page, there);

  if (page) {
    const gone = new Error('The document is gone, and the page with it.');
    try {
      ({ after: source } = await backend.changeRecord(from, (record, beside) => {
        if (!beside) throw new PageNotMoved('target');
        const copy = pageIn(beside, pageId), now = pageIn(record, pageId);
        if (!copy || !sameFiles(copy, there!)) throw new Error('The page was changed in the other document meanwhile.');
        if (!record) throw gone;
        target = beside;
        if (!now) return record;
        if (!sameFiles(now, page)) throw new PageNotMoved('differs');
        if (record.pages.length < 2) throw new PageNotMoved('last');
        progress.sent = true;
        return { ...record, pages: record.pages.filter(item => item !== now) };
      }, [to]));
    } catch (error) { if (error !== gone) throw error; source = undefined; }
  }
  // Only now, with the page in the other document and not here.
  const old = page ?? seen;
  if (old) await cleanUp(backend, from, unusedOf(old, [...source?.pages ?? [], there]));
  return [source, target];
};
const cleanUp = async (backend: DocumentBackend, id: string, references: string[] | 'all') => {
  if (!references.length) return;
  // Leftover files only take up space; the change itself is already saved.
  try { await backend.deleteImages(id, references); }
  catch (error) { console.warn('Could not remove unused document page images.', error); }
};

/**
 * Moves a page to the end of another document: copies its pictures, adds it there, removes it here, then deletes the
 * old files. Wherever this stops, one of the documents has the page, and it can simply be done again: the page is known
 * there by its id. Afterwards the screen has what is stored, also after a failure: with an outdated one, somebody could
 * remove the last copy as one too many.
 */
export const movePage = async (store: DocumentStore, from: string, pageId: string, to: string, show: ShowStored): Promise<void> => {
  if (from === to) throw new Error('The page is in this document already.');
  const { backend } = store, both = [from, to], key = JSON.stringify([from, pageId, to]), seen = pageIn(store.known(from), pageId);
  const progress: Progress = { sent: unsure.has(key) };
  let failure: unknown, records: Stored[];
  try { records = await carryOver(backend, from, pageId, to, progress, seen); }
  catch (error) {
    failure = error;
    try { records = await readAll(backend, both); }
    catch {
      if (progress.added) show(to, await store.take(progress.added));
      if (progress.sent) unsure.add(key);
      throw progress.sent ? new PageNotMoved('unknown', error) : error instanceof PageNotMoved ? error : new PageNotMoved('unchanged', error);
    }
  }
  unsure.delete(key);
  await showAll(store, both, records, show);
  if (!failure) return;
  if (failure instanceof PageNotMoved) throw failure;
  const here = pageIn(records[0], pageId), there = pageIn(records[1], pageId);
  if (here || !there) throw new PageNotMoved(!here ? 'gone' : there ? 'twice' : 'unchanged', failure);
  // It is moved, and only the answer was lost. The old files go if the new ones can be read.
  if (seen) await checkCopy(backend, undefined, there).then(() => cleanUp(backend, from, unusedOf(seen, [...records[0]?.pages ?? [], there])), error => console.warn('The old files of a moved page stay.', error));
};

/** Removes a page that the screen shows in `others` as well, unless this is its last copy. */
export const removeCopy = async (store: DocumentStore, id: string, pageId: string, others: string[], show: ShowStored): Promise<void> => {
  const { backend } = store, all = [id, ...others];
  let removed: DocumentPage | undefined, records: Stored[] = [];
  try {
    const { after } = await backend.changeRecord(id, (record, ...beside) => {
      records = [record, ...beside];
      const page = pageIn(record, pageId);
      if (!record || !page) return record ?? null; // done already
      if (!beside.some(other => pageIn(other, pageId))) throw new PageNotMoved('only');
      if (record.pages.length < 2) throw new PageNotMoved('last');
      removed = page;
      return { ...record, pages: record.pages.filter(item => item !== page) };
    }, others);
    records[0] = after ?? undefined;
  } catch (error) {
    try { records = await readAll(backend, all); }
    catch { throw new PageNotMoved('unknown', error); }
    await showAll(store, all, records, show);
    if (error instanceof PageNotMoved || pageIn(records[0], pageId)) throw error;
    if (removed) await cleanUp(backend, id, unusedOf(removed, records[0]?.pages ?? []));
    return;
  }
  await showAll(store, all, records, show);
  if (removed) await cleanUp(backend, id, unusedOf(removed, records[0]?.pages ?? []));
};

/**
 * Deletes a document with its pages and images, unless it has the last copy of a page that the screen shows in one of
 * `others` too. What it has is read in the same step, as this page may not know all of its pages.
 */
export const deleteDocument = async (store: DocumentStore, id: string, others: ArchiveDocument[], show: ShowStored): Promise<void> => {
  const { backend } = store, mark = deletion(), again = new Error('More documents have to be looked at.');
  const showing = (pageId: string) => others.filter(other => pageIn(other, pageId)).map(other => other.id);
  const beside = new Set((store.known(id)?.pages ?? []).flatMap(page => showing(page.id)));
  let sent = unsure.has(id);
  try {
    // The rules and the history want to know first who deletes it.
    if (mark) await backend.changeRecord(id, stored => stored ? { ...stored, ...mark } : null);
    for (;;) {
      try {
        await backend.changeRecord(id, (record, ...records) => {
          const single = (record?.pages ?? []).filter(page => !records.some(other => pageIn(other, page.id))).flatMap(page => showing(page.id));
          if (single.some(other => !beside.has(other))) { single.forEach(other => beside.add(other)); throw again; }
          if (single.length) throw new PageNotMoved('only');
          sent = true;
          return null;
        }, [...beside]);
        break;
      } catch (error) { if (error !== again) throw error; }
    }
  } catch (error) {
    const all = [id, ...beside];
    let records: Stored[] | undefined;
    try { records = await readAll(backend, all); }
    catch (reason) { console.warn('The documents could not be read again.', reason); }
    if (error instanceof PageNotMoved) {
      if (records) await showAll(store, all, records, show);
      throw error;
    }
    if (!records && sent) { unsure.add(id); throw new PageNotMoved('unknown', error); }
    if (!records || records[0]) { unsure.delete(id); throw error; }
    // It is gone, and only the answer was lost.
  }
  unsure.delete(id);
  store.forget(id);
  await cleanUp(backend, id, 'all');
};
