// The image files of the photos and documents. Whoever has the link of one can open it without signing in, so all
// links are renewed when someone loses access. And files that nothing uses are removed: restored images and previews
// that a newer one replaced, and what a failed upload left, which an editor's app may not delete itself.
import { randomUUID } from 'node:crypto';
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import type { getStorage } from 'firebase-admin/storage';

type Bucket = ReturnType<ReturnType<typeof getStorage>['bucket']>;
type StoredFile = ReturnType<Bucket['file']>;
const COLLECTIONS = ['photos', 'documents'] as const;
const LINK = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)\?.*\btoken=([\w-]+)/;

const allFiles = async (bucket: Bucket) => (await Promise.all(COLLECTIONS.map(name => bucket.getFiles({ prefix: `${name}/` })))).flatMap(([files]) => files);
const allRecords = async (db: Firestore) => (await Promise.all(COLLECTIONS.map(name => db.collection(name).get()))).flatMap(({ docs }) => docs);
const inParallel = async <T>(items: T[], workers: number, work: (item: T) => Promise<unknown>) => {
  const queue = [...items];
  await Promise.all(Array.from({ length: workers }, async () => { for (let item; (item = queue.shift()) !== undefined;) await work(item); }));
};
/** The value with every text in it, however deep, replaced. */
const mapTexts = (value: unknown, change: (text: string) => string): unknown =>
  typeof value === 'string' ? change(value) : Array.isArray(value) ? value.map(item => mapTexts(item, change))
    : value && Object.getPrototypeOf(value) === Object.prototype ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapTexts(item, change)])) : value;

/**
 * Every image gets a new link, and the old ones stop working. At first both work, until all records have the new
 * ones; so if this fails on the way, everything still opens and it can simply run again.
 */
export const newImageLinks = async (db: Firestore, bucket: Bucket, settleMs = 60_000): Promise<number> => {
  const renewed = new Map<string, { file: StoredFile; old: string[]; token: string; version: string | number | undefined }>();
  await inParallel(await allFiles(bucket), 40, async file => {
    const old = String(file.metadata.metadata?.firebaseStorageDownloadTokens || '').split(',').filter(Boolean), token = randomUUID();
    try {
      const [{ metageneration }] = await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: [token, ...old].join(',') } }, { ifMetagenerationMatch: file.metadata.metageneration });
      renewed.set(file.name, { file, old, token, version: metageneration });
    } catch (error) { if (![404, 412].includes(Number((error as { code?: unknown }).code))) throw error; } // deleted or replaced just now: its link is new
  });
  // A link that was made meanwhile, for a replaced image, stays as it is.
  const renew = (text: string) => {
    const [, path, token] = LINK.exec(text) ?? [], found = path && renewed.get(decodeURIComponent(path));
    return found && found.old.includes(token) ? text.replace(`token=${token}`, `token=${found.token}`) : text;
  };
  const change = (data: object) => Object.fromEntries(Object.entries(data).flatMap(([field, value]) => { const next = mapTexts(value, renew); return JSON.stringify(next) === JSON.stringify(value) ? [] : [[field, next]]; }));
  const relink = async () => inParallel((await allRecords(db)).filter(record => Object.keys(change(record.data())).length), 20, ({ ref }: { ref: DocumentReference }) => db.runTransaction(async transaction => {
    const stored = await transaction.get(ref), changes = stored.exists ? change(stored.data()!) : {};
    if (Object.keys(changes).length) transaction.update(ref, changes);
  }));
  await relink();
  await inParallel([...renewed.values()], 40, async ({ file, token, version }) => {
    try { await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } }, { ifMetagenerationMatch: version }); }
    catch (error) { if (![404, 412].includes(Number((error as { code?: unknown }).code))) throw error; }
  });
  // Someone may have been saving an image just then, with the link from before.
  await new Promise(resolve => setTimeout(resolve, settleMs));
  await relink();
  return renewed.size;
};

const WEEK = 7 * 24 * 3600_000;
/** More than this at once, and more than a tenth of all files, is a mistake somewhere: leftovers are few. */
const MOST = 100;
/** Files that no photo or document names. New ones may belong to a save that is still under way. */
export const unusedFiles = async (db: Firestore, bucket: Bucket, now = Date.now()): Promise<StoredFile[]> => (await findUnused(db, bucket, now)).unused;
const findUnused = async (db: Firestore, bucket: Bucket, now: number) => {
  const files = await allFiles(bucket), used = new Set<string>(), records = await allRecords(db); // in this order: what is saved meanwhile counts
  if (!records.length) throw new Error('No photos or documents could be read, so nothing can be called unused.');
  for (const record of records) mapTexts(record.data(), text => { const path = LINK.exec(text)?.[1]; if (path) used.add(decodeURIComponent(path)); return text; });
  return { unused: files.filter(file => !used.has(file.name) && Date.parse(String(file.metadata.timeCreated)) < now - WEEK), total: files.length };
};
export const removeUnused = async (db: Firestore, bucket: Bucket, now = Date.now()): Promise<number> => {
  const { unused, total } = await findUnused(db, bucket, now);
  if (unused.length > Math.max(MOST, total / 10)) throw new Error(`${unused.length} files seem to be unused, which is too many to be true. Nothing was deleted. Look at them with scripts/unused-files.mjs.`);
  await inParallel(unused, 10, async file => { console.log(`Deleting ${file.name}, which nothing uses.`); await file.delete(); });
  return unused.length;
};
