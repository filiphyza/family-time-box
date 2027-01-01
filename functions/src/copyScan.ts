// Copies a scan into the folder of another photo, when two photos become one. The app could only download the
// pictures and upload them again. The same people may do it who may upload a picture (firebase/storage.rules).
import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { getStorage } from 'firebase-admin/storage';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';

type Bucket = ReturnType<ReturnType<typeof getStorage>['bucket']>;
const ID = /^[\w-]{1,128}$/, PICTURE = /^photos\/[\w-]{1,128}\/(original|restored)[\w.-]{0,128}$/;
const isMissing = (error: unknown) => Number((error as { code?: unknown }).code) === 404;

export const copyScan = async (db: Firestore, bucket: Bucket, auth: CallableRequest['auth'], data: unknown): Promise<{ originalUrl: string; restoredUrl?: string }> => {
  const email = auth?.token.email_verified === true && auth.token.email;
  if (!email) throw new HttpsError('unauthenticated', 'Sign in first.');
  const member = (await db.doc(`members/${email.toLowerCase()}`).get()).data();
  if (!['editor', 'owner'].includes(member?.role)) throw new HttpsError('permission-denied', 'Only editors and the owner add pictures.');

  const { bucket: name, photoId, original, restored } = (data ?? {}) as Record<string, unknown>;
  const isPicture = (path: unknown): path is string => typeof path === 'string' && PICTURE.test(path);
  // A picture in another bucket is not lost: the app copies it itself.
  if (name !== bucket.name || typeof photoId !== 'string' || !ID.test(photoId) || !isPicture(original) || !(restored === undefined || isPicture(restored))) throw new HttpsError('invalid-argument', 'These are no pictures of a photo.');

  const path = `photos/${photoId}/original-scan-${randomUUID()}`, made: ReturnType<Bucket['file']>[] = [];
  const copy = async (from: string, to: string) => {
    const source = bucket.file(from), target = bucket.file(to), token = randomUUID();
    const [before] = await source.getMetadata();
    made.push(target);
    // The link of the source is not taken along: it ends with its own file.
    await source.copy(target, { contentType: before.contentType, ...(before.cacheControl ? { cacheControl: before.cacheControl } : {}), metadata: { firebaseStorageDownloadTokens: token }, preconditionOpts: { ifGenerationMatch: 0 } });
    const [after] = await target.getMetadata();
    if (!after.md5Hash || after.md5Hash !== before.md5Hash || Number(after.size) !== Number(before.size)) throw new HttpsError('data-loss', 'The copy is not identical.');
    return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(to)}?alt=media&token=${token}`;
  };
  // Both are awaited before anything is removed: a copy that is still being made would stay.
  const [one, two] = await Promise.allSettled([copy(original, path), restored === undefined ? undefined : copy(restored as string, `${path}-restored`)]);
  if (one.status === 'fulfilled' && two.status === 'fulfilled') return { originalUrl: one.value!, ...(two.value ? { restoredUrl: two.value } : {}) };
  await Promise.all(made.map(file => file.delete().catch(() => {}))); // what stays goes with the nightly clean-up
  const { reason } = [one, two].find(result => result.status === 'rejected') as PromiseRejectedResult;
  throw isMissing(reason) ? new HttpsError('not-found', 'A picture is not there.', { lost: true }) : reason;
};
