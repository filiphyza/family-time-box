import { describe, expect, it } from 'vitest';
import { toArchivePhoto, type ArchivePhoto } from '../src/archive';
import { confirmedValue, photoDetail, searchPhotos } from '../src/queries';
import { planFaceName, planMarkUnconfirmed, planPhotoDetails, planTreeSuggestion, planWithdrawFromPhoto, planWithdrawTreeSuggestion, SUGGESTED_BY, type TreeSuggestionInput } from '../src/suggestions';
import type { FamilyTreeSuggestions } from '../../types';
import { applyTreeSuggestion, applyTreeSuggestions, describeTreeSuggestion, projectTree, suggestionBranch, treeSuggestionProblem, validateTreeSuggestions, withNeeds } from '../../utils/treeSuggestions';
import { emptyTreeSuggestions } from '../../utils/treeSuggestions';
import { rawPhotos, tree } from './fixtures';

const photos = () => rawPhotos.map(photo => toArchivePhoto(structuredClone(photo)));
const photo = (id: string) => photos().find(item => item.id === id)!;
const known = new Set(rawPhotos.map(item => item.id));
/** Applies a patch the way Firestore would (dotted paths are nested fields). */
const applyPatch = (target: ArchivePhoto, patch: Record<string, unknown>): ArchivePhoto => {
  const next: any = structuredClone(target);
  for (const [path, value] of Object.entries(patch)) {
    const parts = path.split('.');
    let node = next;
    for (const part of parts.slice(0, -1)) node = node[part] ??= {};
    if (value === undefined) delete node[parts.at(-1)!]; else node[parts.at(-1)!] = value;
  }
  return next;
};

describe('photo detail suggestions', () => {
  it('fills empty fields and flags them like the app does', () => {
    const { patch, changed } = planPhotoDetails(photo('p3'), { date: '1975', description: 'Výlet do Tatier', reason: 'Same coats as p1', basedOnPhotoIds: ['p1'] }, known);
    expect(changed).toEqual(['date', 'description']);
    expect(patch).toEqual({
      dateOfPhoto: '1975', 'aiMetadata.dateOfPhoto': { value: '1975', sourcePhotoIds: ['p1'], suggestedBy: SUGGESTED_BY, reason: 'Same coats as p1' },
      description: 'Výlet do Tatier', 'aiMetadata.description': { value: 'Výlet do Tatier', sourcePhotoIds: ['p1'], suggestedBy: SUGGESTED_BY, reason: 'Same coats as p1' },
    });
    const after = applyPatch(photo('p3'), patch);
    // Read tools keep reporting it as unconfirmed.
    expect(confirmedValue(after, 'description')).toBe('');
    expect(photoDetail(after, tree)).toMatchObject({ description: null, date: 'unknown', unconfirmedAiSuggestions: { description: { value: 'Výlet do Tatier', suggestedBy: 'Claude' } } });
    expect(searchPhotos([after], tree, { text: 'tatier' }).total).toBe(0);
    expect(searchPhotos([after], tree, { withPendingSuggestions: true }).total).toBe(1);
  });

  it('never replaces what the family entered', () => {
    expect(() => planPhotoDetails(photo('p1'), { location: 'Bratislava' }, known)).toThrow(/already has a place/);
    expect(() => planPhotoDetails(photo('p1'), { description: 'x' }, known)).toThrow(/already has a description/);
  });

  it('may replace an unconfirmed suggestion', () => {
    // p2's location is still the app's suggestion "Senica"? No: p2 has location Bratislava and an AI value Senica, so Bratislava is the family's.
    const withSuggestion = applyPatch(photo('p3'), planPhotoDetails(photo('p3'), { location: 'Senica' }, known).patch);
    const { patch } = planPhotoDetails(withSuggestion, { location: 'Skalica' }, known);
    expect(patch.location).toBe('Skalica');
    expect(() => planPhotoDetails(applyPatch(withSuggestion, patch), { location: 'Skalica' }, known)).toThrow(/already suggested/);
  });

  it('checks dates, evidence and empty input', () => {
    expect(() => planPhotoDetails(photo('p3'), { date: '24.12.1995' }, known)).toThrow(/YYYY/);
    expect(() => planPhotoDetails(photo('p3'), { date: '--05' }, known)).toThrow(/YYYY/);
    expect(() => planPhotoDetails(photo('p3'), { location: 'x', basedOnPhotoIds: ['nope'] }, known)).toThrow(/basedOnPhotoIds/);
    expect(() => planPhotoDetails(photo('p3'), { location: 'x', basedOnPhotoIds: ['p3'] }, known)).toThrow(/basedOnPhotoIds/);
    expect(() => planPhotoDetails(photo('p3'), {}, known)).toThrow(/at least one/);
  });

  it('leaves alone what the photo\'s file suggests until the family decided', () => {
    const fromFile = { ...photo('p3'), location: 'Vzorovo', aiMetadata: { location: { value: 'Vzorovo', sourcePhotoIds: [], suggestedBy: 'file' } } };
    expect(() => planPhotoDetails(fromFile, { location: 'Senica' }, known)).toThrow(/file itself suggests a place \("Vzorovo"\).*confirm or dismiss/);
    expect(() => planPhotoDetails(fromFile, { location: 'Senica', date: '1975' }, known)).toThrow(/file itself/);
    expect(planPhotoDetails(fromFile, { date: '1975' }, known).changed).toEqual(['date']);
    expect(() => planMarkUnconfirmed(fromFile, tree, { location: true })).toThrow(/waiting for the family/);
    expect(() => planWithdrawFromPhoto(fromFile, { field: 'location' })).toThrow(/leave it to the family/);
    // Dismissed, or replaced by the family: the old suggestion no longer counts.
    expect(planPhotoDetails({ ...fromFile, location: '' }, { location: 'Senica' }, known).changed).toEqual(['place']);
    expect(() => planPhotoDetails({ ...fromFile, location: 'Skalica' }, { location: 'Senica' }, known)).toThrow(/the family entered/);
  });

  it('withdraws only Claude\'s own pending values', () => {
    const suggested = applyPatch(photo('p3'), planPhotoDetails(photo('p3'), { date: '1975' }, known).patch);
    // The only entry: the whole aiMetadata map goes, so nothing is left behind.
    expect(planWithdrawFromPhoto(suggested, { field: 'date' })).toEqual({ dateOfPhoto: '', aiMetadata: undefined });
    // Other entries stay.
    const both = applyPatch(suggested, planPhotoDetails(suggested, { location: 'Senica' }, known).patch);
    expect(planWithdrawFromPhoto(both, { field: 'date' })).toEqual({ dateOfPhoto: '', 'aiMetadata.dateOfPhoto': undefined });
    expect(() => planWithdrawFromPhoto(photo('p1'), { field: 'date' })).toThrow(/no pending date/);
    // p2's location suggestion came from the app (and is not the current value), so nothing to withdraw.
    expect(() => planWithdrawFromPhoto(photo('p2'), { field: 'location' })).toThrow(/no pending/);
  });
});

describe('face name suggestions', () => {
  it('tags a detected face, links the tree person and adds the name as tentative', () => {
    const { patch, tag } = planFaceName(photo('p3'), tree, { person: 'palo', faceId: 'd' });
    expect(tag).toMatchObject({ name: 'Pavol Hyža', personId: 'palo', aiSuggested: true, aiAddedPerson: true, suggestedBy: 'Claude', x: 0.5, y: 0.5 });
    expect(patch.people).toEqual(['Pavol Hyža']);
    const after = applyPatch(photo('p3'), patch);
    expect(photoDetail(after, tree)).toMatchObject({ people: [], unconfirmedAiSuggestions: { faces: [{ name: 'Pavol Hyža', faceTagId: tag.id, suggestedBy: 'Claude' }] } });
    expect(photoDetail(after, tree).facesWithoutTag).toBeUndefined();

    const withdraw = planWithdrawFromPhoto(after, { faceTagId: tag.id });
    expect(withdraw).toEqual({ faceTags: [], people: [] });
  });

  it('lists untagged detected faces for choosing one', () => {
    // p1 has 3 detected faces with zero-size boxes at 0,0; tags sit elsewhere, so all count as untagged.
    expect(photoDetail(photo('p1'), tree).facesWithoutTag?.[0]).toEqual({ faceId: 'a', centre: { xPercent: 1, yPercent: 1 }, sizePercent: 1 });
  });

  it('refuses duplicates and occupied spots', () => {
    expect(() => planFaceName(photo('p1'), tree, { person: 'Filip Hyža', x: 10, y: 10 })).toThrow(/already has a face tag/);
    expect(() => planFaceName(photo('p1'), tree, { person: 'Eva Hyžová', x: 40.5, y: 31 })).toThrow(/Another tag/);
    expect(() => planFaceName(photo('p1'), tree, { person: 'Eva Hyžová', faceId: 'zzz' })).toThrow(/No detected face/);
    expect(() => planFaceName(photo('p1'), tree, { person: 'Eva Hyžová' })).toThrow(/faceId/);
  });

  it('names no face while the name in the photo\'s file still waits for the app', () => {
    const waiting = { ...photo('p3'), autoSuggestions: { faces: false, metadata: false, file: true } };
    expect(() => planFaceName(waiting, tree, { person: 'palo', faceId: 'd' })).toThrow(/file itself names somebody/);
    expect(planFaceName({ ...waiting, autoSuggestions: { ...waiting.autoSuggestions, file: false } }, tree, { person: 'palo', faceId: 'd' }).tag.name).toBe('Pavol Hyža');
  });

  it('keeps the name when the photo already lists the person', () => {
    const { patch, tag } = planFaceName(photo('p4'), tree, { person: 'Teta Mária', x: 70, y: 20 });
    expect(tag.aiAddedPerson).toBeUndefined();
    expect(patch.people).toBeUndefined();
  });
});

describe('family tree suggestions', () => {
  it('queues a new relative with details, and applying it adds them', () => {
    const { next, suggestion } = planTreeSuggestion(tree, emptyTreeSuggestions(), {
      kind: 'relative', person: 'Pavol Hyža', relation: 'parent', name: 'Emília Hyžová', birthDate: '1905', places: ['Senica'], gender: 'female', reason: 'Named on the back of img012',
    }, known, new Date('2026-12-12T10:00:00Z'));
    expect(next.suggestions).toHaveLength(1);
    expect(suggestion).toMatchObject({ kind: 'relative', personId: 'palo', relation: 'parent', name: 'Emília Hyžová', suggestedBy: 'Claude', createdAt: '2026-12-12T10:00:00.000Z' });
    expect(describeTreeSuggestion(tree, suggestion, 'en')).toEqual({ title: 'Add Emília Hyžová (1905 - ?) as parent of Pavol Hyža (1931 - 2004)', facts: ['born: 1905', 'places: Senica', 'female'] });

    const applied = applyTreeSuggestion(tree, suggestion);
    const emilia = applied.people.find(person => person.name === 'Emília Hyžová')!;
    expect(emilia).toMatchObject({ birthDate: '1905', locations: ['Senica'], relationshipGender: 'female' });
    expect(applied.families.find(family => family.childIds.includes('palo'))?.parentIds).toContain(emilia.id);
    // The original tree is untouched.
    expect(tree.people.some(person => person.name === 'Emília Hyžová')).toBe(false);
  });

  it('completes details without overwriting', () => {
    const { suggestion } = planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'details', person: 'anna', birthDate: '1934', places: ['Senica'] }, known);
    expect(applyTreeSuggestion(tree, suggestion).people.find(person => person.id === 'anna')).toMatchObject({ birthDate: '1934', locations: ['Senica'], maidenName: 'Kudláčová' });
    expect(() => planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'details', person: 'palo', birthDate: '1930' }, known)).toThrow(/already has a different birthDate/);
    const places = planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'details', person: 'palo', places: ['Bratislava'] }, known).suggestion;
    expect(applyTreeSuggestion(tree, places).people.find(person => person.id === 'palo')?.locations).toEqual(['Senica', 'Bratislava']);
  });

  it('keeps someone the family confirmed as living', () => {
    const living = { ...tree, people: tree.people.map(person => person.id === 'filip' ? { ...person, living: true as const } : person) };
    const input = { kind: 'details' as const, person: 'filip' };
    expect(() => planTreeSuggestion(living, emptyTreeSuggestions(), { ...input, deathDate: '2020' }, known)).toThrow(/still lives/);
    const { suggestion } = planTreeSuggestion(living, emptyTreeSuggestions(), { ...input, places: ['Senica'] }, known);
    expect(describeTreeSuggestion(living, suggestion, 'en').title).toBe('Complete the details of Filip Hyža (1989)');
    expect(applyTreeSuggestion(living, suggestion).people.find(person => person.id === 'filip')).toMatchObject({ living: true, locations: ['Senica'] });
    // A date of death that was suggested before the mark does not undo it.
    const late = applyTreeSuggestion(living, { ...suggestion, details: { deathDate: '2020' } }).people.find(person => person.id === 'filip')!;
    expect(late.living).toBe(true);
    expect(late.deathDate).toBeUndefined();
  });

  it('refuses impossible, duplicate and unknown requests', () => {
    expect(() => planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'relative', person: 'Nobody', relation: 'child', name: 'X Y' }, known)).toThrow(/No person/);
    // Ján already has two parents.
    expect(() => planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'relative', person: 'jan', relation: 'parent', name: 'Third Parent' }, known)).toThrow(/parentLimit/);
    // Pavol cannot be his own grandson's child.
    expect(() => planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'relative', person: 'filip', relation: 'child', name: 'Pavol Hyža' }, known)).toThrow(/would not fit/);
    const first = planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'relative', person: 'filip', relation: 'spouse', name: 'Veronika Hyžová' }, known);
    expect(() => planTreeSuggestion(tree, first.next, { kind: 'relative', person: 'filip', relation: 'spouse', name: 'veronika hyžová' }, known)).toThrow(/already waiting/);
    expect(() => planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'details', person: 'filip' }, known)).toThrow(/at least one detail/);
  });

  it('reports suggestions that stopped fitting, and withdraws only Claude\'s', () => {
    const { next, suggestion } = planTreeSuggestion(tree, emptyTreeSuggestions(), { kind: 'relative', person: 'filip', relation: 'spouse', name: 'Veronika Hyžová' }, known);
    const married = applyTreeSuggestion(tree, suggestion);
    const rival = { ...suggestion, id: 'other', newPersonId: 'other-person', name: 'Someone Else' };
    expect(treeSuggestionProblem(married, rival)).toBe('spouseLimit');
    expect(planWithdrawTreeSuggestion(next, suggestion.id).suggestions).toEqual([]);
    expect(() => planWithdrawTreeSuggestion({ suggestions: [{ ...suggestion, suggestedBy: undefined }] }, suggestion.id)).toThrow(/not made by Claude/);
  });

  it('builds several generations before anything is confirmed', () => {
    const add = (current: FamilyTreeSuggestions, input: Partial<TreeSuggestionInput>) => planTreeSuggestion(tree, current, { kind: 'relative', person: '', relation: 'child', ...input } as TreeSuggestionInput, known);
    const brother = add(emptyTreeSuggestions(), { person: 'palo', name: 'Michal Hyža', birthDate: '1962' });
    const wife = add(brother.next, { person: brother.suggestion.newPersonId, relation: 'spouse', name: 'Jana Hyžová' });
    const son = add(wife.next, { person: 'Michal Hyža', name: 'Peter Hyža', birthDate: '1990' });
    const grandson = add(son.next, { person: son.suggestion.newPersonId, name: 'Adam Hyža', birthDate: '2015' });
    const dates = add(grandson.next, { kind: 'details', person: wife.suggestion.newPersonId, birthDate: '1964' });
    const all = dates.next.suggestions;
    expect(describeTreeSuggestion(tree, grandson.suggestion, 'en', projectTree(tree, all)).title).toBe('Add Adam Hyža (2015 - ?) as child of Peter Hyža (1990 - ?)');
    // Alone, a later generation has nobody to attach to.
    expect(treeSuggestionProblem(tree, grandson.suggestion)).toBe('invalidTarget');
    expect(withNeeds([grandson.suggestion], all).map(item => item.name)).toEqual(['Michal Hyža', 'Peter Hyža', 'Adam Hyža']);
    expect(suggestionBranch(brother.suggestion, all)).toHaveLength(5);

    const applied = applyTreeSuggestions(tree, all);
    const id = (name: string) => applied.people.find(person => person.name === name)!.id;
    expect(id('Adam Hyža')).toBe(grandson.suggestion.newPersonId);
    expect(applied.families.find(family => family.childIds.includes(id('Peter Hyža')))?.parentIds.sort()).toEqual([id('Michal Hyža'), id('Jana Hyžová')].sort());
    expect(applied.families.find(family => family.childIds.includes(id('Adam Hyža')))?.parentIds).toEqual([id('Peter Hyža')]);
    expect(applied.people.find(person => person.name === 'Jana Hyžová')?.birthDate).toBe('1964');
    // Confirmed one at a time, the rest still fits, and the ids Claude holds stay valid.
    const first = applyTreeSuggestion(tree, brother.suggestion);
    expect(planTreeSuggestion(first, { suggestions: all.slice(1) }, { kind: 'relative', person: brother.suggestion.newPersonId!, relation: 'child', name: 'Eva Malá' }, known).suggestion.personId).toBe(brother.suggestion.newPersonId);

    expect(() => add(dates.next, { person: 'Michal Hyža', name: 'Peter Hyža' })).toThrow(/already waiting/);
    expect(() => add(dates.next, { person: 'Michal Hyža', relation: 'spouse', name: 'Iná Žena' })).toThrow(/spouseLimit/);
    // Withdrawing someone takes along what builds on them.
    expect(planWithdrawTreeSuggestion(dates.next, son.suggestion.id).suggestions.map(item => item.id)).toEqual([brother, wife, dates].map(item => item.suggestion.id));
    expect(() => planWithdrawTreeSuggestion({ suggestions: all.map(item => item.id === grandson.suggestion.id ? { ...item, suggestedBy: 'x' } : item) }, son.suggestion.id)).toThrow(/builds on/);
  });

  it('drops malformed stored entries instead of failing', () => {
    expect(validateTreeSuggestions({ suggestions: [
      { id: 'a', kind: 'relative', personId: 'filip', relation: 'uncle', name: 'X' },
      { id: 'b', kind: 'details', personId: 'filip', details: { birthDate: 'soon' } },
      { id: 'c', kind: 'details', personId: 'filip', details: { birthDate: '1989', bogus: 1 } },
      null,
    ] }).suggestions.map(item => [item.id, item.details])).toEqual([['c', { birthDate: '1989' }]]);
    expect(validateTreeSuggestions(undefined)).toEqual({ suggestions: [] });
  });
});
