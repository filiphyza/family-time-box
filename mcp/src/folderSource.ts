import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ArchiveDocument, FamilyTreeData } from '../../types';
import { loadImageReference, toArchivePhoto, toFamilyTree, type ArchivePhoto, type ArchiveSource } from './archive';
import { toArchiveDocument } from './documents';

const readJson = async (file: string): Promise<unknown | undefined> => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
};

/** The app's folder storage mode: ancestry_db.json, ancestry_documents.json, ancestry_family_tree.json and images/ under one root. */
export class FolderSource implements ArchiveSource {
  readonly root: string;
  constructor(root: string) { this.root = path.resolve(root); }

  get description() { return `archive folder ${this.root}`; }

  async loadPhotos(): Promise<ArchivePhoto[]> {
    const raw = await readJson(path.join(this.root, 'ancestry_db.json'));
    if (raw === undefined) throw new Error(`No ancestry_db.json in ${this.root}. Point FTB_ARCHIVE_FOLDER at the folder chosen in the app.`);
    if (!Array.isArray(raw)) throw new Error('ancestry_db.json is not a list of photos.');
    return raw.map(photo => toArchivePhoto(photo));
  }

  async loadDocuments(): Promise<ArchiveDocument[]> {
    const raw = await readJson(path.join(this.root, 'ancestry_documents.json'));
    if (raw === undefined) return []; // No document added yet.
    if (!Array.isArray(raw)) throw new Error('ancestry_documents.json is not a list of documents.');
    return raw.map(toArchiveDocument);
  }

  async loadFamilyTree(): Promise<FamilyTreeData> {
    return toFamilyTree(await readJson(path.join(this.root, 'ancestry_family_tree.json')));
  }

  loadImage(reference: string) { return loadImageReference(reference, this.root); }
}
