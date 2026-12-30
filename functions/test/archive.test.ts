import { describe, expect, it } from 'vitest';
import { FieldValue } from 'firebase-admin/firestore';
import { SFACE_MODEL_ID } from '../../services/faceRecognition';
import { createSimilarityIndex } from '../../services/sceneEmbedding';
import type { FamilyTreePerson, Photo } from '../../types';
import { applyAutomaticPhotoSuggestions, type SuggestionDomains } from '../../utils/automaticPhotoSuggestions';
import { applyPendingSuggestions, worthARun } from '../src/archive';

const ones = (length: number, at = 0) => Array.from({ length }, (_, index) => Number(index === at));
const face = { id: 'f', x: 10, y: 20, width: 20, height: 30, confidence: 1, embedding: ones(128) };
/** An analysed photo. All look the same, also their faces. */
const photo = (id: string, extra: Partial<Photo> = {}): Photo => {
  const plain: Photo = { id, fileName: `${id}.jpg`, originalUrl: `https://example.invalid/${id}`, uploadDate: 1, description: '', dateOfPhoto: '', location: '', people: [], tags: [], faceTags: [], isRestoring: false,
    faceRecognition: { modelId: SFACE_MODEL_ID, faces: [face] }, ...extra };
  return { ...plain, similarityIndex: createSimilarityIndex(plain, { embedding: ones(1024), gray: Array.from({ length: 256 }, (_, index) => index % 2 ? 1 : -1), mean: 128, deviation: 50, saturation: 0.1, aspect: 1.5 }) };
};
const PEOPLE = [{ id: 'anna', name: 'Anna Vzorová' }, { id: 'eva', name: 'Eva Vzorová' }] as FamilyTreePerson[];
const reference = photo('reference', { dateOfPhoto: '1970', location: 'Vzorovo', people: ['Anna Vzorová'], faceTags: [{ id: 't', name: 'Anna Vzorová', personId: 'anna', x: 20, y: 35 }] });
/** Looks like Anna, but its file names Eva. The server cannot see that, as the details are another record. */
const upload = (autoSuggestions: Photo['autoSuggestions']) => photo('new', { autoSuggestions });
const DETAILS = { 'new-legacy-v1': { fileName: 'new.tif', keywords: ['Osoba: Eva Vzorová'] } };

/** Just enough of Firestore. `reads` has every collection that was read as a whole. */
const memory = (photos: Photo[]) => {
  const records = new Map<string, any>(photos.map(item => [item.id, item])), reads: string[] = [];
  const doc = (id: string) => ({ id, updateTime: records.get(id), data: () => structuredClone(records.get(id)), ref: { update: async (fields: any, { lastUpdateTime }: any) => {
    if (records.get(id) !== lastUpdateTime) throw new Error('changed');
    const next = { ...records.get(id), ...fields };
    for (const key of Object.keys(next)) if (next[key] instanceof FieldValue) delete next[key];
    records.set(id, next);
  } } });
  const query = (ids: () => string[]): any => {
    const get = async () => { const docs = ids().map(doc); return { docs, empty: !docs.length }; };
    return { get, limit: (most: number) => query(() => ids().slice(0, most)), select: () => query(ids),
      where: (path: string, _is: string, value: unknown) => query(() => ids().filter(id => path.split('.').reduce((part, key) => part?.[key], records.get(id)) === value)) };
  };
  const db: any = { collection: (name: string) => name === 'photos' ? { ...query(() => [...records.keys()]), get: () => { reads.push(name); return query(() => [...records.keys()]).get(); } }
    : { get: async () => { reads.push(name); return { docs: [] }; }, doc: () => ({ get: async () => ({ data: () => ({ people: PEOPLE }) }) }) } };
  /** What the open page does with the new photo. */
  const page = (domains: SuggestionDomains) => {
    const { fileDetails: _apart, ...next } = applyAutomaticPhotoSuggestions({ ...records.get('new'), fileDetails: DETAILS }, [...records.values()], PEOPLE, domains);
    records.set('new', next);
  };
  return { db, reads, page, stored: (): Photo => records.get('new') };
};
const names = ({ faceTags }: Photo) => faceTags.map(({ name, suggestedBy }) => [name, suggestedBy]);

describe('a name in the file waits for the page', () => {
  it('the server first: it leaves the faces alone, and the page uses the name of the file', async () => {
    const { db, page, stored } = memory([reference, upload({ faces: true, metadata: true, file: true })]);
    expect(await applyPendingSuggestions(db)).toBe(1);
    expect(stored()).toMatchObject({ dateOfPhoto: '1970', location: 'Vzorovo', faceTags: [], people: [], autoSuggestions: { faces: true, metadata: false, file: true } });
    page({ faces: true, metadata: false, file: true });
    expect(names(stored())).toEqual([['Eva Vzorová', 'file']]);
    expect(worthARun(stored())).toBe(false);
  });

  it('the page first: the server goes on with the other suggestions and keeps the name', async () => {
    const { db, page, stored } = memory([reference, upload({ faces: true, metadata: true, file: true })]);
    page({ faces: false, metadata: false, file: true });
    expect(worthARun(stored())).toBe(true); // also when the page was closed right after
    expect(await applyPendingSuggestions(db)).toBe(1);
    expect(names(stored())).toEqual([['Eva Vzorová', 'file']]);
    expect(stored().autoSuggestions).toEqual({ faces: false, metadata: false, file: false });
  });

  it('once the page found nobody of that name, the server compares the faces', async () => {
    const { db, stored } = memory([reference, upload({ faces: true, metadata: false, file: false })]);
    expect(worthARun(stored())).toBe(true);
    expect(await applyPendingSuggestions(db)).toBe(1);
    expect(names(stored())).toEqual([['Anna Vzorová', undefined]]);
  });

  it('a photo whose faces wait for the page starts no run, and no reading of the whole archive', async () => {
    const waiting = upload({ faces: true, metadata: false, file: true }), { db, reads, stored } = memory([reference, waiting]);
    expect(worthARun(waiting)).toBe(false);
    expect(await applyPendingSuggestions(db)).toBe(0);
    expect(reads).toEqual([]);
    expect(stored()).toBe(waiting);
  });

  it('it does not hide another photo whose faces can be compared', async () => {
    const other = photo('other', { autoSuggestions: { faces: true, metadata: false } });
    const { db } = memory([reference, upload({ faces: true, metadata: false, file: true }), other]);
    expect(await applyPendingSuggestions(db)).toBe(1);
  });
});
