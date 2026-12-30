// The change history: one entry for each thing a save changed, written by the server alone. The trigger on every
// record writes it (recordChange); a nightly run adds what a trigger missed (catchUp).
import { createHash } from 'node:crypto';
import type { DocumentReference, Firestore, Timestamp } from 'firebase-admin/firestore';
import { historyActor, historyEntries, historyEntry, historyFingerprint, historyObjects, NOBODY, WHOLE_TREE, type HistoryEntry, type HistoryObject, type NewHistoryEntry } from '../../utils/history';

export const HISTORY = 'history';
/** For each thing its newest entry, to notice missed changes without reading the whole history. */
export const HISTORY_HEADS = 'historyHeads';
export const HISTORY_COLLECTIONS = ['photos', 'documents', 'photoNotes', 'documentNotes', 'photoFiles', 'archive', 'members', 'suggestions'] as const;
/** Its record says that the first entries were written; until then the nightly run would call everything new. */
const STARTED = 'started';
interface Head { path: string; key: string; entryId: string; at: number; fingerprint: string | null } // null: deleted
interface Addition { id: string; path: string; entry: NewHistoryEntry; at: number; late?: true }

const hash = (...parts: (string | number)[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40);
const keyOf = (item: Pick<HistoryObject, 'kind' | 'targetId'>) => `${item.kind}:${item.targetId}`;
/** The same for the trigger and the nightly run, so that they cannot both record one change. */
const entryId = (path: string, item: Pick<HistoryObject, 'kind' | 'targetId'>, time: Pick<Timestamp, 'seconds' | 'nanoseconds'>) => hash(path, keyOf(item), time.seconds, time.nanoseconds);

const CHUNK = 100; // two writes each, and a transaction takes 500
/** Adds what is not there yet; returns how much that was. */
const write = async (db: Firestore, additions: Addition[]): Promise<number> => {
  const people = new Map<string, string | undefined>();
  for (const by of new Set(additions.flatMap(({ entry }) => entry.by ?? []))) people.set(by, by.includes('/') ? undefined : (await db.collection('members').doc(by).get()).data()?.personId);
  let added = 0;
  for (let start = 0; start < additions.length; start += CHUNK) {
    const chunk = additions.slice(start, start + CHUNK);
    added += await db.runTransaction(async transaction => {
      const refs = chunk.map(({ id, entry }) => [db.collection(HISTORY).doc(id), db.collection(HISTORY_HEADS).doc(hash(keyOf(entry)))] as [DocumentReference, DocumentReference]);
      const stored = await transaction.getAll(...refs.flat());
      let count = 0;
      chunk.forEach(({ id, path, entry, at, late }, index) => {
        const [entryRef, headRef] = refs[index], known = stored[index * 2], head = stored[index * 2 + 1].data() as Head | undefined;
        const byPersonId = entry.by ? people.get(entry.by) : undefined;
        if (!known.exists) { count++; transaction.create(entryRef, { ...entry, at, ...(byPersonId ? { byPersonId } : {}), ...(late ? { late } : {}) } satisfies HistoryEntry); }
        if (entry.targetId !== WHOLE_TREE && (!head || head.at <= at))
          transaction.set(headRef, { path, key: keyOf(entry), entryId: id, at, fingerprint: entry.action === 'deleted' ? null : hash(historyFingerprint(entry)) } satisfies Head);
      });
      return count;
    });
  }
  return added;
};

/** One save. `time`: when it was, from the record itself, or from the event when it is gone. Safe to repeat. */
export const recordChange = (db: Firestore, path: string, before: object | undefined, after: object | undefined, time: Timestamp): Promise<number> =>
  write(db, historyEntries(path, before, after).map(entry => ({ id: entryId(path, entry, time), path, entry, at: time.toMillis() })));

const readAll = async (db: Firestore) => {
  const [heads, ...collections] = await Promise.all([HISTORY_HEADS, ...HISTORY_COLLECTIONS].map(name => db.collection(name).get()));
  const records = collections.flatMap((snapshot, index) => snapshot.docs.map(doc => ({ path: `${HISTORY_COLLECTIONS[index]}/${doc.id}`, data: doc.data(), time: doc.updateTime })));
  return { heads: new Map(heads.docs.filter(doc => doc.id !== STARTED).map(doc => { const head = doc.data() as Head; return [head.key, head]; })), started: heads.docs.some(doc => doc.id === STARTED), records };
};

const SETTLE_MS = 3600_000;
/** Adds changes and deletions that no trigger recorded. What was saved in the last hour is left to its trigger. */
export const catchUp = async (db: Firestore, now = Date.now()): Promise<number> => {
  const { heads, started, records } = await readAll(db), additions: Addition[] = [], same: Head[] = [];
  if (!started) { console.warn('The change history was not started yet: run scripts/start-history.mjs.'); return 0; }
  const recent = new Set<string>(), present = new Set<string>();
  /** The object as its newest entry has it. */
  const last = async (head: Head): Promise<HistoryObject | undefined> => (await db.collection(HISTORY).doc(head.entryId).get()).data() as HistoryEntry | undefined;
  for (const { path, data, time } of records) {
    if (time.toMillis() > now - SETTLE_MS) { recent.add(path); continue; }
    for (const object of historyObjects(path, data)) {
      const head = heads.get(keyOf(object));
      present.add(keyOf(object));
      if (head?.fingerprint === hash(historyFingerprint(object))) continue;
      const entry = historyEntry(head && head.fingerprint !== null ? await last(head) : undefined, object, historyActor(path, undefined, data));
      if (entry) additions.push({ id: entryId(path, object, time), path, entry, at: time.toMillis(), late: true });
      else if (head) same.push({ ...head, fingerprint: hash(historyFingerprint(object)) });
    }
  }
  for (const [key, head] of heads) {
    if (head.fingerprint === null || present.has(key) || recent.has(head.path) || head.at > now - SETTLE_MS) continue;
    const before = await last(head), entry = before && historyEntry(before, undefined, NOBODY);
    if (entry) additions.push({ id: hash(head.entryId, 'gone'), path: head.path, entry, at: now, late: true });
  }
  // What differs without being a change, as moved notes do, is compared like this from now on.
  for (let start = 0; start < same.length; start += CHUNK) await db.runTransaction(async transaction => {
    const chunk = same.slice(start, start + CHUNK), refs = chunk.map(head => db.collection(HISTORY_HEADS).doc(hash(head.key)));
    (await transaction.getAll(...refs)).forEach((stored, index) => { if (stored.data()?.entryId === chunk[index].entryId) transaction.set(refs[index], chunk[index]); });
  });
  return write(db, additions);
};

/** How everything is when the history begins. Without `apply` it only counts. */
export const startHistory = async (db: Firestore, { apply }: { apply: boolean }): Promise<{ missing: number; written: number; treeBytes: number }> => {
  const { heads, records } = await readAll(db), at = Date.now();
  const additions = records.flatMap(({ path, data }) => historyObjects(path, data).filter(object => !heads.has(keyOf(object))).map((object): Addition => (
    { id: hash(path, keyOf(object), 'start'), path, at, entry: { ...historyEntry(undefined, object, NOBODY)!, via: 'script', action: 'start' } })));
  const tree = records.find(({ path }) => path === 'archive/familyTree');
  const written = apply ? await write(db, additions) : 0;
  if (apply) await db.collection(HISTORY_HEADS).doc(STARTED).set({ at });
  return { missing: additions.length, written, treeBytes: tree ? Buffer.byteLength(JSON.stringify(tree.data)) : 0 };
};
