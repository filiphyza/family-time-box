import type { ArchiveDocument, DocumentPage } from '../types';
import { isCode, pageImages, PageNotMoved, sameBytes, type DocumentBackend } from './documentStorage';

// The key in a link can be renewed at any time (functions/src/images.ts); the file stays the same.
const fileOf = (reference: string) => reference.replace(/([?&])token=[\w-]+/, '$1');
const filesOf = (pages: DocumentPage[] | undefined) => new Set((pages || []).flatMap(pageImages).map(fileOf));
const sameFiles = (a: DocumentPage, b: DocumentPage) => pageImages(a).map(fileOf).join() === pageImages(b).map(fileOf).join();

/** Both records as they are stored now. */
const readBoth = async (backend: DocumentBackend, from: string, to: string) => {
  let records: (ArchiveDocument | undefined)[] = [];
  const read = new Error('Only reading.');
  try { await backend.changeRecord(from, (source, target) => { records = [source, target]; throw read; }, to); }
  catch (error) { if (error !== read) throw error; }
  return records;
};

/** Fails unless `there` can be read and has every picture of `page`. It may have more: an enhanced version made since. */
const checkCopy = async (backend: DocumentBackend, page: DocumentPage | undefined, there: DocumentPage) => {
  for (const field of ['originalUrl', 'restoredUrl', 'thumbnailUrl'] as const) {
    const copy = there[field] && await backend.readImage(there[field]!);
    if (!page?.[field] || field === 'thumbnailUrl') continue; // the preview follows from the others
    if (!copy || !await sameBytes(await backend.readImage(page[field]!), copy)) throw new PageNotMoved('differs');
  }
};

/**
 * Moves a page to the end of another document: copies its pictures, adds it there, then removes it here. Wherever this
 * stops, one of the documents has the page, and it can simply be done again: the page is known there by its id.
 * `added` hears of the page in the other document as soon as it is there. Returns the files that nothing uses any
 * more. `seen`: the page as this device knew it, for when it is removed here already.
 */
export const movePage = async (backend: DocumentBackend, from: string, pageId: string, to: string, added: (page: DocumentPage) => Promise<void>, seen?: DocumentPage): Promise<string[]> => {
  if (from === to) throw new Error('The page is in this document already.');
  const pageOf = (record: ArchiveDocument | undefined) => record?.pages?.find(({ id }) => id === pageId);
  const [source, target] = await readBoth(backend, from, to);
  const page = pageOf(source);
  let there = pageOf(target), checked = false, sent = false;
  if (!target) throw new PageNotMoved('target');
  if (!page && !there) throw new PageNotMoved('gone');
  if (page && source!.pages.length < 2) throw new PageNotMoved('last');

  if (!there) {
    const copy = await backend.copyPage(page!, to);
    const drop = () => backend.deleteImages(to, pageImages(copy)).catch(error => console.warn('Could not remove unused copies of a page.', error));
    try {
      const { after } = await backend.changeRecord(to, record => {
        if (!record) throw new PageNotMoved('target');
        // Another tab may have been faster. Or this is the second try of a save whose answer was lost.
        sent = true;
        return pageOf(record) ? record : { ...record, pages: [...record.pages || [], copy] };
      });
      there = pageOf(after)!;
    } catch (error) {
      if (!sent || !isCode(error)) await drop(); // otherwise it may have been saved, and the page there needs them
      throw error;
    }
    checked = sameFiles(there, copy);
    if (!checked) await drop();
  }
  await added(there);
  if (!checked) await checkCopy(backend, page, there);

  let left = source?.pages;
  if (page) {
    const gone = new Error('The document is gone, and the page with it.');
    try {
      ({ after: { pages: left } } = await backend.changeRecord(from, (record, beside) => {
        if (!beside) throw new PageNotMoved('target');
        const copy = pageOf(beside), now = pageOf(record);
        if (!copy || !sameFiles(copy, there!)) throw new Error('The page was changed in the other document meanwhile.');
        if (!record) throw gone;
        if (!now) return record;
        if (!sameFiles(now, page)) throw new PageNotMoved('differs');
        if (record.pages.length < 2) throw new PageNotMoved('last');
        return { ...record, pages: record.pages.filter(item => item !== now) };
      }, to));
    } catch (error) { if (error !== gone) throw error; left = []; }
  }
  const used = new Set([...filesOf(left), ...filesOf([there])]);
  return [page ?? seen].flatMap(item => item ? pageImages(item) : []).filter(reference => !used.has(fileOf(reference)));
};
