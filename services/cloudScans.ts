import { getFunctions, httpsCallable } from 'firebase/functions';
import { getMetadata, ref, type FirebaseStorage } from 'firebase/storage';
import { PictureLost, type ScanPictures } from './storageService';

/** Where the functions run (functions/.env, ANALYSIS_REGION). */
const FUNCTIONS_REGION = import.meta.env.VITE_FUNCTIONS_REGION || 'us-central1';

/** Its path, for a file of this archive in the cloud. */
const pathOf = (storage: FirebaseStorage, address: string): string | undefined => {
  if (!address.startsWith('https://firebasestorage.googleapis.com/')) return undefined;
  try { const file = ref(storage, address); return file.bucket === ref(storage).bucket ? file.fullPath : undefined; }
  catch { return undefined; }
};

/** Lets the function copyScan copy pictures that are in the cloud already. Undefined when it cannot, as in a project without the functions: this device does it then. */
export const copyInCloud = async (storage: FirebaseStorage, photoId: string, { originalUrl, restoredUrl }: ScanPictures): Promise<ScanPictures | undefined> => {
  const original = pathOf(storage, originalUrl), restored = restoredUrl && pathOf(storage, restoredUrl);
  if (!original || restoredUrl && !restored) return undefined;
  try {
    const copy = httpsCallable<object, ScanPictures>(getFunctions(storage.app, FUNCTIONS_REGION), 'copyScan', { timeout: 30_000 });
    return (await copy({ bucket: ref(storage).bucket, photoId, original, ...(restored ? { restored } : {}) })).data;
  } catch (cause) {
    if ((cause as { details?: { lost?: boolean } }).details?.lost) throw new PictureLost('A picture is not there.', { cause });
    console.warn('The cloud could not copy a scan, so this device does it.', (cause as { code?: string }).code);
    return undefined;
  }
};

/** See StorageAdapter.checksum. */
export const checksum = async (storage: FirebaseStorage, stored: string): Promise<string | undefined> => {
  const path = pathOf(storage, stored);
  if (!path) return undefined;
  let timeout: number | undefined;
  try {
    // Firebase would go on trying for two minutes.
    const found = await Promise.race([getMetadata(ref(storage, path)), new Promise<undefined>(resolve => { timeout = window.setTimeout(resolve, 10_000); })]);
    return found?.md5Hash && `${found.md5Hash} ${found.size}`;
  } catch (cause) {
    if ((cause as { code?: string }).code === 'storage/object-not-found') throw new PictureLost('A picture is not there.', { cause });
    return undefined;
  } finally { clearTimeout(timeout); }
};
