// Reads the search data of the cloud archive (photoIndexes) and keeps it on this device. Not through the client that
// reads everything else: that one goes through its whole cache for every question, and on a phone these tens of
// megabytes then take longer than the 10 seconds after which it believes that there is no connection.
import type { FirebaseApp } from 'firebase/app';
import { collection, documentId, getCount, getDocs, getFirestore, limit, orderBy, query, startAfter, Timestamp, where, type QueryConstraint, type QueryDocumentSnapshot } from 'firebase/firestore/lite';
import { PHOTO_INDEX_COLLECTION, indexesOf, type PhotoIndexes } from '../utils/photoIndexes';

// Changes that are read again on each visit: a margin for clock differences between writers, since
// server timestamps are not strictly ordered by commit.
const SYNC_MARGIN_MS = 10 * 60 * 1000;
// So many are asked for at once, a few megabytes. A weak connection may never get all of them in one go.
const PAGE = 100;
const PATIENCE = 120_000; // for one page; a request without an answer would hold up the jobs for good

type Records = Map<string, PhotoIndexes>;

const openStore = (project: string): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const request = indexedDB.open(`ancestry-lens-search-data-${project}`, 1);
  request.onupgradeneeded = () => { request.result.createObjectStore('records'); request.result.createObjectStore('state'); };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const done = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** What this device has, and up to when it has all changes, in ms. */
const readStore = async (db: IDBDatabase): Promise<{ records: Records; until: number }> => {
  const transaction = db.transaction(['records', 'state']), records = transaction.objectStore('records');
  const [ids, values, until] = await Promise.all([done(records.getAllKeys()), done(records.getAll()), done(transaction.objectStore('state').get('until'))]);
  return { records: new Map(ids.map((id, index) => [String(id), values[index] as PhotoIndexes])), until: Number(until) || 0 };
};
/** Together: a mark without its records would hide them for good. */
const writeStore = (db: IDBDatabase, records: Records, until?: number): Promise<void> => new Promise((resolve, reject) => {
  const transaction = db.transaction(['records', 'state'], 'readwrite');
  for (const [id, value] of records) transaction.objectStore('records').put(value, id);
  if (until !== undefined) transaction.objectStore('state').put(until, 'until');
  transaction.oncomplete = () => resolve();
  transaction.onerror = transaction.onabort = () => reject(transaction.error);
});

const inTime = async <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Reading the search data took too long.')), PATIENCE); })]); }
  finally { clearTimeout(timer); }
};

/** What arrived before reading all records by id was cut off, for the next attempt on this page. */
export interface SearchDataProgress { records: Records; last?: QueryDocumentSnapshot }

/**
 * Every index record. From the server only those changed since the last visit, oldest first: when that is cut off, the
 * next attempt goes on after those that arrived. If some are still missing (they carry no time, or this device lost
 * them), all come by id.
 */
export const loadSearchData = async (app: FirebaseApp, progress: SearchDataProgress): Promise<Records> => {
  const all = collection(getFirestore(app), PHOTO_INDEX_COLLECTION);
  let store: IDBDatabase | null = null, records: Records = new Map(), until = 0;
  try {
    store = await openStore(app.options.projectId!);
    ({ records, until } = await readStore(store));
  } catch (error) { console.warn('Search data is not kept on this device', error); }
  const keep = async (docs: QueryDocumentSnapshot[], changedUntil?: number) => {
    const page: Records = new Map(docs.map(snapshot => [snapshot.id, indexesOf(snapshot.data())]));
    for (const [id, value] of page) records.set(id, value);
    // Without room on the device the data is still good for this visit.
    if (store && docs.length) try { await writeStore(store, page, changedUntil); } catch (error) { console.warn('Search data could not be kept on this device', error); store.close(); store = null; }
    return page;
  };
  const readPages = async (filters: QueryConstraint[], onPage: (docs: QueryDocumentSnapshot[]) => Promise<void>, last?: QueryDocumentSnapshot) => {
    for (;;) {
      const { docs } = await inTime(getDocs(query(all, ...filters, ...(last ? [startAfter(last)] : []), limit(PAGE))));
      await onPage(docs);
      if (docs.length < PAGE) return;
      last = docs[docs.length - 1];
    }
  };
  try {
    await readPages([where('updatedAt', '>', Timestamp.fromMillis(Math.max(0, until - SYNC_MARGIN_MS))), orderBy('updatedAt')], async docs => {
      const last = docs[docs.length - 1]?.data().updatedAt;
      await keep(docs, last instanceof Timestamp ? last.toMillis() : undefined);
    });
    // Records deleted elsewhere may linger here (harmless: their photos are gone), so only fewer
    // records than the server has means that some are missing.
    if (records.size >= (await inTime(getCount(all))).data().count) return records;
    await readPages([orderBy(documentId())], async docs => {
      for (const [id, value] of await keep(docs)) progress.records.set(id, value);
      progress.last = docs[docs.length - 1] ?? progress.last;
    }, progress.last);
    const found = new Map(progress.records);
    progress.records.clear(); progress.last = undefined;
    return found;
  } finally { store?.close(); }
};
