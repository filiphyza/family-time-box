import type { FamilyTreeData, FamilyTreeSuggestions } from '../types';
import { emptyFamilyTree, validateFamilyTree } from '../utils/familyTree';
import { emptyTreeSuggestions, validateTreeSuggestions } from '../utils/treeSuggestions';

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

  private async read(key: string): Promise<unknown> {
    const db = await this.open();
    return new Promise<unknown>((resolve, reject) => {
      const transaction = db.transaction('tree', 'readonly');
      const request = transaction.objectStore('tree').get(key);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not load the family tree.'));
      transaction.onerror = () => {};
    });
  }

  private async write(key: string, value: unknown): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('tree', 'readwrite');
      transaction.objectStore('tree').put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not save the family tree.'));
      transaction.onerror = () => {};
    });
  }

  async loadFamilyTree(): Promise<FamilyTreeData> {
    const value = await this.read('familyTree');
    return value === undefined ? emptyFamilyTree() : validateFamilyTree(value);
  }

  async saveFamilyTree(tree: FamilyTreeData): Promise<void> {
    await this.write('familyTree', validateFamilyTree(tree));
  }

  async loadTreeSuggestions(): Promise<FamilyTreeSuggestions> {
    const value = await this.read('treeSuggestions');
    return value === undefined ? emptyTreeSuggestions() : validateTreeSuggestions(value);
  }

  async saveTreeSuggestions(value: FamilyTreeSuggestions): Promise<void> {
    await this.write('treeSuggestions', validateTreeSuggestions(value));
  }
}
