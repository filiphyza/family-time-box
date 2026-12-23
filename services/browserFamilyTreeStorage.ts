import type { FamilyTreeArchive, FamilyTreeData, FamilyTreeSuggestions } from '../types';
import { parseTree, treeRecords, type TreeChange, type TreePart, type TreeWritten } from './treeStorage';

const KEYS: Record<TreePart, string> = { tree: 'familyTree', suggestions: 'treeSuggestions' };

// A separate database leaves the existing photo database and its migrations untouched.
export class BrowserFamilyTreeStorage {
  private database?: Promise<IDBDatabase>;

  private open(): Promise<IDBDatabase> {
    if (!this.database) {
      this.database = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('ancestry-lens-family-tree', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('tree');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); this.database = undefined; };
          resolve(db);
        };
      }).catch(error => { this.database = undefined; throw error; });
    }
    return this.database;
  }

  private async read(part: TreePart): Promise<FamilyTreeArchive> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('tree', 'readonly');
      const request = transaction.objectStore('tree').get(KEYS[part]);
      transaction.oncomplete = () => { try { resolve(parseTree({ [part]: request.result })); } catch (error) { reject(error); } };
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not load the family tree.'));
      transaction.onerror = () => {};
    });
  }

  async loadFamilyTree(): Promise<FamilyTreeData> { return (await this.read('tree')).tree; }
  async loadTreeSuggestions(): Promise<FamilyTreeSuggestions> { return { suggestions: (await this.read('suggestions')).suggestions }; }

  /** Reads and writes in one transaction, so nothing another tab saves can come in between. */
  async changeTree(parts: TreePart[], change: TreeChange): Promise<TreeWritten> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('tree', 'readwrite');
      const store = transaction.objectStore('tree');
      let failure: unknown, written: TreeWritten;
      const requests = parts.map(part => store.get(KEYS[part]));
      requests[requests.length - 1].onsuccess = () => {
        try {
          const before = parseTree(Object.fromEntries(parts.map((part, index) => [part, requests[index].result])));
          const next = change(before);
          for (const [part, record] of treeRecords(next)) store.put(record, KEYS[part]);
          written = { before, after: { ...before, ...next } };
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(written);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not save the family tree.'));
      transaction.onerror = () => {};
    });
  }
}
