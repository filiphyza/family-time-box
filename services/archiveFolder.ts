export type ArchiveDirectoryHandle = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
};

const DB_NAME = 'ancestry-lens-folder';
const STORE_NAME = 'handles';
const HANDLE_KEY = 'archive';

async function openHandles(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export async function loadArchiveHandle(): Promise<ArchiveDirectoryHandle | undefined> {
  const db = await openHandles();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).get(HANDLE_KEY);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export async function saveArchiveHandle(handle: ArchiveDirectoryHandle): Promise<void> {
  const db = await openHandles();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

/** Replaces the content as a whole: a write that fails leaves the file as it was. */
export async function writeFile(handle: FileSystemFileHandle, content: string | Blob): Promise<void> {
  const writable = await handle.createWritable();
  try { await writable.write(content); await writable.close(); }
  catch (error) { try { await writable.abort(); } catch {} throw error; }
}

// While another tab or program replaces a file, it is missing, locked or incomplete for a moment.
const PASSING = ['NotFoundError', 'NotReadableError', 'SyntaxError'];
const RETRIES = 10, RETRY_MS = 100;

/**
 * One JSON file of a folder archive. Every change writes the whole file, so one that cannot be read must
 * never pass for an empty one: the next change would replace everything in it.
 */
export class ArchiveFile {
  private seen = false; // it had content on this visit, so it cannot be new

  /**
   * `inUse`: whether something else in the folder shows that the file existed before.
   * `mayBeEmpty`: a file without content is like a missing one, not a damaged one.
   */
  constructor(
    private name: string, private folder: () => FileSystemDirectoryHandle,
    private inUse: () => Promise<boolean> = async () => false, private mayBeEmpty = false,
  ) {}

  /** The content, or undefined when the archive has no such file yet. Any other failure is thrown, after trying for about a second. */
  async read(): Promise<unknown> {
    for (let left = RETRIES, missing = 0; ; left--) {
      try {
        const text = await (await (await this.folder().getFileHandle(this.name)).getFile()).text();
        if (!text.trim() && this.mayBeEmpty) throw new DOMException(`${this.name} is empty.`, 'NotFoundError');
        const value: unknown = JSON.parse(text);
        this.seen = true;
        return value;
      } catch (error) {
        const { name } = error as Error;
        // Looks twice: without other signs, a file that is just being replaced would seem new.
        if (name === 'NotFoundError' && !this.seen && !await this.inUse() && missing++) return undefined;
        if (!left || !PASSING.includes(name)) throw error;
        await new Promise(resolve => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  /**
   * The records in a file that holds a list. `create` starts a new file with an empty one. Images are stored before
   * the record that names them, and images without a file mean that the file was lost.
   */
  async list<T>(create = false): Promise<T[]> {
    const records = await this.read();
    if (records === undefined) {
      if (create) await this.write([]);
      return [];
    }
    if (!Array.isArray(records)) throw new Error(`${this.name} is damaged.`);
    return records;
  }

  /** Only after a read in the same turn of the write queue. A file that was there and is gone is not created again. */
  async write(value: unknown): Promise<void> {
    await writeFile(await this.folder().getFileHandle(this.name, { create: !this.seen }), JSON.stringify(value, null, 2));
    this.seen = true;
  }
}

/** Whether the images folder holds a file with such a name. */
export async function hasImage(images: FileSystemDirectoryHandle, matches: (name: string) => boolean): Promise<boolean> {
  const { keys } = images as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }; // not in the DOM typings here
  for await (const name of keys.call(images)) if (matches(name)) return true;
  return false;
}
