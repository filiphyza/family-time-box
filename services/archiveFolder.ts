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

/** The file is missing or empty although the folder shows that it had content. It was not found on this visit either. */
export class ArchiveFileLostError extends Error {
  constructor(name: string) { super(`${name} is missing or empty, but the archive folder has files that belong to it.`); }
}

/**
 * One JSON file of a folder archive. Every change writes the whole file, so one that cannot be read must
 * never pass for an empty one: the next change would replace everything in it.
 */
export class ArchiveFile {
  private seen = false; // it had content on this visit, so it cannot be new

  /**
   * `hadContent`: whether something else in the folder shows that the file had content before. Without such a sign,
   * a missing or empty file is a new one: the browser creates a file before its first content is written.
   */
  constructor(private name: string, private folder: () => FileSystemDirectoryHandle, private hadContent: (empty: boolean) => Promise<boolean> = async () => false) {}

  /** The content, or undefined when the archive has none yet. Any other failure is thrown, after trying for about a second. */
  async read(): Promise<unknown> {
    for (let left = RETRIES, looks = 0; ; left--) {
      let empty = false;
      try {
        const text = await (await (await this.folder().getFileHandle(this.name)).getFile()).text();
        empty = !text.trim();
        if (empty) throw new DOMException(`${this.name} is empty.`, 'NotFoundError');
        const value: unknown = JSON.parse(text);
        this.seen = true;
        return value;
      } catch (error) {
        const { name } = error as Error;
        const unseen = name === 'NotFoundError' && !this.seen;
        // Looks twice: without other signs, a file that is just being replaced would seem new.
        if (unseen && !await this.hadContent(empty) && looks++) return undefined;
        if (!left || !PASSING.includes(name)) throw unseen ? new ArchiveFileLostError(this.name) : error;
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

  /** The user gave up a lost list. Does nothing if it is back, and fails if the file is there but cannot be read. */
  async replaceLostList(): Promise<void> {
    try { await this.read(); }
    catch (error) {
      if (!(error instanceof ArchiveFileLostError)) throw error;
      await this.write([]);
    }
  }

  /** Only after a read in the same turn of the write queue. A file that was there and is gone is not created again. */
  async write(value: unknown): Promise<void> {
    const content = JSON.stringify(value, null, 2);
    if (this.seen) await writeFile(await this.folder().getFileHandle(this.name), content);
    // One tab at a time, so that a failed first write never removes a file that another tab has just made.
    else await navigator.locks.request(`new ${this.name}`, () => this.writeFirst(content));
    this.seen = true;
  }

  private async writeFirst(content: string): Promise<void> {
    const folder = this.folder();
    let created = false;
    let handle: FileSystemFileHandle;
    try { handle = await folder.getFileHandle(this.name); }
    catch (error) {
      if ((error as Error).name !== 'NotFoundError') throw error;
      handle = await folder.getFileHandle(this.name, { create: true });
      created = true;
    }
    if (!created && (await (await handle.getFile()).text()).trim()) throw new Error(`${this.name} got its content elsewhere meanwhile.`);
    try { await writeFile(handle, content); }
    catch (error) {
      try { if (created && !(await handle.getFile()).size) await folder.removeEntry(this.name); }
      catch (cleanupError) { console.warn(`Could not remove the empty ${this.name}.`, cleanupError); }
      throw error;
    }
  }
}

const UUID = '[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}';
/** The names the app gives, and gave, to the original of a photo; a replaced one has an id of its own. */
export const PHOTO_ORIGINAL = new RegExp(`^(?!document_).+_original(?:_${UUID})?\\.(?:jpe?g|png|webp|gif)$`);
/** The same for the images of a document page. Every one has always had an id of its own. */
export const DOCUMENT_IMAGE = new RegExp(`^document_.+_(?:original|restored|thumbnail)_${UUID}\\.(?:jpg|png|webp|gif)$`);

/** Whether the images folder holds a file with such a name. */
export async function hasImage(images: FileSystemDirectoryHandle, name: RegExp): Promise<boolean> {
  const { keys } = images as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }; // not in the DOM typings here
  for await (const file of keys.call(images)) if (name.test(file)) return true;
  return false;
}
