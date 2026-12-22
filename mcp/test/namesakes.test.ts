import { describe, expect, it } from 'vitest';
import { toArchivePhoto } from '../src/archive';
import { listPeople, personDetail, photoDetail, searchPhotos } from '../src/queries';
import { planFaceName, planTreeSuggestion } from '../src/suggestions';
import { applyTreeSuggestion, describeTreeSuggestion } from '../../utils/treeSuggestions';
import { validateFamilyTree } from '../../utils/familyTree';
import type { FamilyTreeData } from '../../types';

// Grandfather and grandson with the same name.
const tree: FamilyTreeData = validateFamilyTree({
  rootId: 'young',
  people: [
    { id: 'old', name: 'Jozef Hyža', birthDate: '1890', deathDate: '1962' },
    { id: 'father', name: 'Ján Hyža', birthDate: '1930' },
    { id: 'young', name: 'Jozef Hyža', birthDate: '1960' },
  ],
  families: [{ id: 'f1', parentIds: ['old'], childIds: ['father'] }, { id: 'f2', parentIds: ['father'], childIds: ['young'] }],
});
const photo = (id: string, extra: Record<string, unknown>) => toArchivePhoto({ id, fileName: `${id}.jpg`, uploadDate: 1, dateOfPhoto: '1961', description: '', people: ['Jozef Hyža'], tags: [], faceTags: [], originalUrl: 'x', ...extra });
const photos = [
  photo('by-id', { personIds: ['old'] }),
  photo('by-tag', { faceTags: [{ id: 't', name: 'Jozef Hyža', personId: 'young', x: 10, y: 10 }] }),
  photo('both', { personIds: ['old', 'young'] }),
  photo('unknown', {}),
];
const ids = (person: string) => searchPhotos(photos, tree, { person }).photos.map(item => item.id).sort();

describe('people with the same name', () => {
  it('keeps their photos apart', () => {
    expect(ids('old')).toEqual(['both', 'by-id']);
    expect(ids('young')).toEqual(['both', 'by-tag']);
    expect(ids('Jozef Hyža (1890 - 1962)')).toEqual(['both', 'by-id']);
    const listed = listPeople(photos, tree);
    expect(listed.people.map(({ id, photoCount }) => [id, photoCount])).toEqual(expect.arrayContaining([['old', 2], ['young', 2], ['father', 0]]));
    expect(listed.taggedButNotInTree).toEqual([{ name: 'Jozef Hyža', photoCount: 1 }]);
    expect(photoDetail(photos[2], tree).people).toEqual([
      { name: 'Jozef Hyža', label: 'Jozef Hyža (1890 - 1962)', personId: 'old' }, { name: 'Jozef Hyža', label: 'Jozef Hyža (1960 - ?)', personId: 'young' }]);
    expect(searchPhotos(photos, tree, { person: 'old' }).photos.find(item => item.id === 'both')?.people).toEqual(['Jozef Hyža (1890 - 1962)', 'Jozef Hyža (1960 - ?)']);
    expect(photoDetail(photos[3], tree).people).toEqual([{ name: 'Jozef Hyža', label: 'Jozef Hyža' }]);
  });

  it('asks which one is meant instead of guessing', () => {
    expect(() => personDetail(photos, tree, 'Jozef Hyža')).toThrow(/id old.*id young/);
    expect(personDetail(photos, tree, 'young').photos.count).toBe(2);
  });

  it('suggests a second face for the other person on the same photo', () => {
    expect(() => planFaceName(photos[1], tree, { person: 'young', x: 50, y: 50 })).toThrow(/already has/);
    const { patch, tag } = planFaceName(photos[1], tree, { person: 'old', x: 50, y: 50 });
    expect(tag).toMatchObject({ name: 'Jozef Hyža', personId: 'old', aiSuggested: true });
    expect(patch).not.toHaveProperty('people'); // the name is already there
  });

  it('adds a namesake only when told it is someone else, and keeps the identity unique', () => {
    const input = { kind: 'relative' as const, person: 'young', relation: 'child' as const, name: 'Ján Hyža', birthDate: '1990' };
    expect(() => planTreeSuggestion(tree, { suggestions: [] }, input, new Set())).toThrow(/Ján Hyža \(1930 - \?\) \[id father\].*newPerson: true/);
    const { next, suggestion } = planTreeSuggestion(tree, { suggestions: [] }, { ...input, newPerson: true }, new Set());
    expect(describeTreeSuggestion(tree, suggestion, 'en')).toEqual({ title: 'Add Ján Hyža (1990 - ?) as child of Jozef Hyža (1960 - ?)', facts: ['not the same person as Ján Hyža (1930 - ?)', 'born: 1990'] });
    expect(applyTreeSuggestion(tree, suggestion).people.filter(person => person.name === 'Ján Hyža').map(person => person.birthDate)).toEqual(['1930', '1990']);
    expect(() => planTreeSuggestion(tree, { suggestions: [] }, { ...input, birthDate: '1930', newPerson: true }, new Set())).toThrow(/must be unique/);
    // The same goes for someone who is only suggested so far.
    expect(() => planTreeSuggestion(tree, next, { ...input, newPerson: true }, new Set())).toThrow(/must be unique/);
    // The same name and birth date with another maiden name is another person.
    expect(planTreeSuggestion(tree, next, { ...input, maidenName: 'Iná', newPerson: true }, new Set()).next.suggestions).toHaveLength(2);
    expect(() => planTreeSuggestion(tree, { suggestions: [] }, { ...input, name: 'Peter Hyža (1990)' }, new Set())).toThrow(/without years/);
  });

  it('links the relative that was meant', () => {
    const spare = validateFamilyTree({ ...tree, people: [...tree.people, { id: 'third', name: 'Jozef Hyža', birthDate: '1700' }] });
    const input = { kind: 'relative' as const, person: 'old', relation: 'parent' as const };
    expect(() => planTreeSuggestion(spare, { suggestions: [] }, { ...input, name: 'Jozef Hyža' }, new Set())).toThrow(/Several people/);
    const { suggestion } = planTreeSuggestion(spare, { suggestions: [] }, { ...input, name: 'third' }, new Set());
    expect(suggestion).toMatchObject({ name: 'Jozef Hyža', relativeId: 'third' });
    const applied = applyTreeSuggestion(spare, suggestion);
    expect(applied.people).toHaveLength(4);
    expect(applied.families.some(family => family.parentIds.includes('third') && family.childIds.includes('old'))).toBe(true);
  });
});

describe('internal notes and unconfirmed marks', () => {
  const marked = photo('marked', { location: 'Senica', notes: 'Žatva pri Dunaji', personIds: ['old'], unconfirmed: { date: true, location: false, people: [{ name: 'Jozef Hyža', personId: 'old' }, { name: 'Gone' }] } });

  it('are returned and searched', () => {
    expect(photoDetail(marked, tree)).toMatchObject({ notes: 'Žatva pri Dunaji', description: null, familyUnsureAbout: ['date', 'person: Jozef Hyža'] });
    expect(searchPhotos([marked, photos[0]], tree, { text: 'zatva' }).photos).toMatchObject([{ id: 'marked', notes: 'Žatva pri Dunaji', familyUnsureAbout: ['date', 'person: Jozef Hyža'] }]);
    expect(photoDetail(photos[0], tree)).not.toHaveProperty('familyUnsureAbout');
  });
});
