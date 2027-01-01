import { describe, expect, it } from 'vitest';
import { toArchivePhoto, type ArchivePhoto } from '../src/archive';
import { confirmedValue, photoDetail, searchPhotos } from '../src/queries';
import { isClaudesParagraph, planAddNotes, planEditNote, planFaceName, planFileDetails, planMarkUnconfirmed, planNeedsRescan, planPhotoDetails, planTreeSuggestion, planWithdrawFromPhoto, planWithdrawTreeSuggestion, slovakToday, SUGGESTED_BY, type TreeSuggestionInput } from '../src/suggestions';
import type { FamilyTreeSuggestions } from '../../types';
import { applyTreeSuggestion, applyTreeSuggestions, describeTreeSuggestion, projectTree, suggestionBranch, treeSuggestionProblem, validateTreeSuggestions, withNeeds } from '../../utils/treeSuggestions';
import { emptyTreeSuggestions } from '../../utils/treeSuggestions';
import { MOST_LETTERS } from '../../utils/fileSource';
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

describe('unsure suggestions', () => {
  const detail = (item: ArchivePhoto) => photoDetail(item, tree);
  const unsure = (id = 'p3') => applyPatch(photo(id), planPhotoDetails(photo(id), { date: '1975', dateUnconfirmed: true, location: 'Senica' }, known).patch);

  it('marks only what is unsure, and says so as part of the suggestion, not as the family\'s doubt', () => {
    const { patch, changed } = planPhotoDetails(photo('p3'), { date: '1975', dateUnconfirmed: true, location: 'Senica' }, known);
    expect(changed).toEqual(['date', 'place']);
    expect(patch).toMatchObject({ dateOfPhoto: '1975', 'unconfirmed.date': true, location: 'Senica' });
    expect(patch).not.toHaveProperty(['unconfirmed.location']);
    expect(detail(unsure()).unconfirmedAiSuggestions).toMatchObject({ date: { value: '1975', unsure: true }, location: { value: 'Senica' } });
    expect(detail(unsure()).unconfirmedAiSuggestions!.location).not.toHaveProperty('unsure');
    expect(detail(unsure())).not.toHaveProperty('familyUnsureAbout');
  });

  it('changes the mark of Claude\'s own waiting suggestion, and keeps it when nothing is said about it', () => {
    const sure = applyPatch(photo('p3'), planPhotoDetails(photo('p3'), { date: '1975', reason: 'Title' }, known).patch);
    expect(planPhotoDetails(sure, { date: '1975', dateUnconfirmed: true }, known)).toEqual({ patch: { 'unconfirmed.date': true }, changed: ['date'] });
    expect(planPhotoDetails(unsure(), { date: '1975', dateUnconfirmed: false }, known)).toEqual({ patch: { 'unconfirmed.date': false }, changed: ['date'] });
    expect(() => planPhotoDetails(unsure(), { date: '1975' }, known)).toThrow(/already suggested/);
    expect(() => planPhotoDetails(unsure(), { date: '1975', dateUnconfirmed: true }, known)).toThrow(/already suggested/);
  });

  it('another value, or an old mark on an empty field, brings no doubt along', () => {
    expect(planPhotoDetails(unsure(), { date: '1976' }, known).patch).toMatchObject({ dateOfPhoto: '1976', 'unconfirmed.date': false });
    const old = { ...photo('p3'), unconfirmed: { date: true, people: [{ name: 'Pavol Hyža' }] } };
    expect(planPhotoDetails(old, { date: '1975' }, known).patch['unconfirmed.date']).toBe(false);
    expect(planFaceName(old, tree, { person: 'palo', faceId: 'd' }).patch['unconfirmed.people']).toEqual([]);
  });

  it('needs the value beside the mark, and leaves the marks of others alone', () => {
    expect(() => planPhotoDetails(photo('p3'), { dateUnconfirmed: true, location: 'Senica' }, known)).toThrow(/dateUnconfirmed.*date/);
    expect(() => planPhotoDetails(photo('p3'), { locationUnconfirmed: true }, known)).toThrow(/locationUnconfirmed.*location/);
    for (const suggestedBy of ['file', undefined]) {
      const other = { ...photo('p3'), location: 'Vzorovo', aiMetadata: { location: { value: 'Vzorovo', sourcePhotoIds: [], suggestedBy } } };
      expect(() => planPhotoDetails(other, { location: 'Vzorovo', locationUnconfirmed: true }, known)).toThrow(/not suggested by Claude/);
    }
  });

  it('a person can be suggested as unsure, and the mark changed on the same face', () => {
    const { patch, tag } = planFaceName(photo('p3'), tree, { person: 'palo', faceId: 'd', unconfirmed: true });
    expect(patch['unconfirmed.people']).toEqual([{ name: 'Pavol Hyža', personId: 'palo' }]);
    const after = applyPatch(photo('p3'), patch);
    expect(detail(after)).toMatchObject({ people: [], unconfirmedAiSuggestions: { faces: [{ name: 'Pavol Hyža', unsure: true }] } });
    expect(detail(after)).not.toHaveProperty('familyUnsureAbout');
    const again = planFaceName(after, tree, { person: 'palo', faceId: 'd', unconfirmed: false });
    expect(again).toEqual({ patch: { 'unconfirmed.people': [] }, tag });
    expect(() => planFaceName(after, tree, { person: 'palo', faceId: 'd' })).toThrow(/already has a suggested face tag/);
    expect(() => planFaceName(after, tree, { person: 'palo', faceId: 'd', unconfirmed: true })).toThrow(/already has a suggested face tag/);
    expect(() => planFaceName(after, tree, { person: 'palo', x: 90, y: 90, unconfirmed: false })).toThrow(/already has a suggested face tag/);
  });

  it('does not make somebody unsure whom the family named', () => {
    expect(() => planFaceName(photo('p4'), tree, { person: 'Teta Mária', x: 70, y: 20, unconfirmed: true })).toThrow(/already named/);
  });

  it('somebody else with the same name can be unsure, and leaves no mark behind', () => {
    const namesakes = { ...tree, people: [...tree.people, { ...tree.people[0], id: 'a1', name: 'Anna Nová' }, { ...tree.people[0], id: 'a2', name: 'Anna Nová' }] };
    const before = { ...photo('p3'), people: ['Anna Nová'], personIds: ['a1'] };
    const { patch, tag } = planFaceName(before, namesakes, { person: 'a2', faceId: 'd', unconfirmed: true });
    expect(patch['unconfirmed.people']).toEqual([{ name: 'Anna Nová', personId: 'a2' }]);
    const after = applyPatch(before, patch), read = photoDetail(after, namesakes);
    expect(read.unconfirmedAiSuggestions).toMatchObject({ faces: [{ personId: 'a2', unsure: true }] });
    expect(read).not.toHaveProperty('familyUnsureAbout');
    expect(planWithdrawFromPhoto(after, { faceTagId: tag.id }, namesakes)).toEqual({ faceTags: [], 'unconfirmed.people': [] });
    expect(() => planFaceName(before, namesakes, { person: 'a1', faceId: 'd', unconfirmed: true })).toThrow(/already named/);
  });

  it('withdrawing takes the mark along', () => {
    expect(planWithdrawFromPhoto(unsure(), { field: 'date' })).toMatchObject({ dateOfPhoto: '', 'unconfirmed.date': false });
    const { patch, tag } = planFaceName(photo('p3'), tree, { person: 'palo', faceId: 'd', unconfirmed: true });
    expect(planWithdrawFromPhoto(applyPatch(photo('p3'), patch), { faceTagId: tag.id })).toEqual({ faceTags: [], people: [], 'unconfirmed.people': [] });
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

describe('file details', () => {
  const withDetails = (details: object, more: object = {}) => ({ ...photo('p1'), ...more, fileDetails: { 'p1-legacy-v1': details } }) as ArchivePhoto;
  const path = (field: string, scan = 'p1-legacy-v1') => `fileDetails.${scan}.${field}`;

  it('has only what changes, for the scan that is shown', () => {
    expect(planFileDetails(photo('p1'), { path: ' Album\\img1.tif ', back: 'Na rube: Ján Vzor' })).toEqual({ [path('path')]: 'Album\\img1.tif', [path('back')]: 'Na rube: Ján Vzor' });
    expect(planFileDetails({ ...photo('p1'), originalRevision: 'rev.2' }, { originalScan: 'img7' })).toEqual({ [path('originalScan', 'rev.2')]: 'img7' });
    expect(planFileDetails(withDetails({ back: 'x', path: 'y' }), { back: 'x', path: 'z' }, true)).toEqual({ [path('path')]: 'z' });
    expect(planFileDetails(withDetails({ back: 'x' }), { back: 'x' })).toEqual({});
  });

  it('removes a detail with an empty text, and a typed print size is not a calculated one', () => {
    const calculated = withDetails({ printSize: '9 × 13 cm', printSizeCalculated: true, back: 'x' });
    const cleared = planFileDetails(calculated, { back: '  ' }, true);
    expect(Object.entries(cleared)).toEqual([[path('back'), undefined]]);
    expect(planFileDetails(photo('p1'), { back: '' })).toEqual({});
    for (const [printSize, stored] of [['9 × 13 cm', {}], ['10 × 15 cm', { [path('printSize')]: '10 × 15 cm' }], ['', { [path('printSize')]: undefined }]] as const) {
      const patch = planFileDetails(calculated, { printSize });
      expect(patch).toStrictEqual({ ...stored, [path('printSizeCalculated')]: undefined });
    }
  });

  it('replaces or removes a value only with replace, and names what is there', () => {
    const full = withDetails({ path: 'Album\\img1.tif', originalScan: 'img7', printSize: '9 × 13 cm', back: 'Ján Vzor 1950' });
    for (const [field, value] of [['path', 'Album\\img1.tif'], ['originalScan', 'img7'], ['printSize', '9 × 13 cm'], ['back', 'Ján Vzor 1950']] as const) {
      for (const next of ['iné', ' ']) {
        expect(() => planFileDetails(full, { [field]: next })).toThrow(new RegExp(`Nothing was saved.*${field} \\("${value.replace(/\\/g, '\\\\')}"\\).*replace: true`));
        expect(planFileDetails(full, { [field]: next }, true)).toHaveProperty([path(field)]);
      }
      expect(planFileDetails(full, { [field]: ` ${value} ` })).toEqual({});
    }
    // One that is empty does not go through beside one that is refused, and each of these is named.
    expect(() => planFileDetails(withDetails({ back: 'a', path: 'b' }), { back: 'x', path: 'y', printSize: 'z' })).toThrow(/path \("b"\); back \("a"\)/);
    expect(planFileDetails(withDetails({ printSize: '9 × 13 cm', printSizeCalculated: true }), { printSize: '10 × 15 cm' })).toHaveProperty([path('printSize')], '10 × 15 cm');
  });

  it('refuses what is too long, nothing at all, and the texts of the file itself', () => {
    expect(planFileDetails(photo('p1'), { back: 'x'.repeat(MOST_LETTERS) })).toHaveProperty([path('back')]);
    expect(() => planFileDetails(photo('p1'), { back: 'x'.repeat(MOST_LETTERS + 1) })).toThrow(String(MOST_LETTERS));
    expect(() => planFileDetails(photo('p1'), {})).toThrow('at least one');
    expect(() => planFileDetails(photo('p1'), { comment: 'x' } as any)).toThrow(/file's own texts/);
  });
});

it('sets the rescan mark, and clears it to false, which the automatic check respects', () => {
  expect(planNeedsRescan(photo('p1'), true)).toEqual({ needsRescan: true });
  expect(planNeedsRescan({ ...photo('p1'), needsRescan: true }, true)).toBeNull();
  expect(planNeedsRescan({ ...photo('p1'), needsRescan: true }, false)).toStrictEqual({ needsRescan: false });
  expect(planNeedsRescan({ ...photo('p1'), needsRescan: false }, false)).toBeNull();
  expect(planNeedsRescan(photo('p1'), false)).toStrictEqual({ needsRescan: false }); // no mark yet: the check may still set one
});

describe('internal notes', () => {
  const today = '3. 1. 2027', OWN = 'Poznámka (Claude, 22. 12. 2026):\nNa fotke je dvor.';
  const having = (notes: string) => ({ ...photo('p1'), notes });
  const edit = (notes: string, paragraph: string, replacement: string | null) => planEditNote(having(notes), { paragraph, replacement, today }).notes;
  const add = (notes: string, text: string) => planAddNotes(having(notes), text, today).notes;

  it('the day is the one in Slovakia', () => {
    expect(slovakToday(new Date('2026-12-31T22:59:00Z'))).toBe('31. 12. 2026');
    expect(slovakToday(new Date('2026-12-31T23:00:00Z'))).toBe('1. 1. 2027');
    expect(slovakToday(new Date('2027-07-05T22:00:00Z'))).toBe('6. 7. 2027'); // summer time
  });

  it.each(['Poznámka (Claude, 22. 12. 2026):\nDvor', 'Metadáta zo súboru (doplnil Claude, 22. 12. 2026):', '(Claude 5.1.2027)', '(Claude 5.1.2027) Dvor', 'Je to dvor (Claude, 5. 1. 2027)', '\n Kontext (z albumu) (doplnil Claude 1. 2. 2026):\r\nDvor'])('%j is Claude\'s', text => {
    expect(isClaudesParagraph(text)).toBe(true);
  });
  it.each(['Claude hovorí, že je to dvor.', 'Je to dvor (podľa Claude)', 'Claude, 22. 12. 2026: dvor', 'Dvor\nPoznámka (Claude, 22. 12. 2026):', 'Claude (22. 12. 2026): dvor', 'Pani (Claudette, 22. 12. 2026)', 'Pani (Claude\u0301, 22. 12. 2026)', 'Dvor (Claude, 1975)', 'Dvor (Claude) (22. 12. 2026)', 'Dvor (Claude, 45. 13. 2026)', ''])('%j is not', text => {
    expect(isClaudesParagraph(text)).toBe(false);
  });

  it('replaces one paragraph with today\'s date in its heading, and nothing else', () => {
    const before = '  Babka:  dvor \r\n\r\n\r\nDedo \n \n', after = '\n\n\n  Teta\t\n';
    expect(edit(before + OWN + after, OWN, 'Na fotke je záhrada.')).toBe(`${before}Poznámka (Claude, 3. 1. 2027):\nNa fotke je záhrada.${after}`);
    expect(edit('Metadáta zo súboru (doplnil Claude, 22.12.2026): Dvor', 'Metadáta zo súboru (doplnil Claude, 22.12.2026): Dvor', 'Záhrada $& $1')).toBe('Metadáta zo súboru (doplnil Claude, 3. 1. 2027): Záhrada $& $1');
    expect(edit('(Claude 5.1.2027) Dvor', '(Claude 5.1.2027) Dvor', 'Záhrada')).toBe('(Claude 3. 1. 2027) Záhrada');
  });

  it('finds the paragraph whatever its line ends and outer spaces, but not with other words', () => {
    const windows = `Babka\r\n\r\n${OWN.replace('\n', '\r\n')}\r\n\r\nDedo`;
    expect(edit(windows, `\n ${OWN}  `, 'Záhrada')).toBe('Babka\r\n\r\nPoznámka (Claude, 3. 1. 2027):\r\nZáhrada\r\n\r\nDedo');
    expect(edit(windows, OWN, null)).toBe('Babka\r\n\r\nDedo');
    for (const other of [OWN.replace('dvor', 'Dvor'), OWN.replace('je dvor', 'je  dvor'), OWN.slice(0, -1), 'Na fotke je dvor.']) expect(() => edit(windows, other, 'x')).toThrow(/no such paragraph/);
  });

  it('a first line that is a sentence is replaced as a whole, and the result has a normal heading', () => {
    for (const old of ['Je to dvor (Claude, 5. 1. 2027)', 'Je to dvor (Claude, 5. 1. 2027)\nVľavo Ján', 'Dvor (Claude, 5. 1. 2027), asi v lete.',
      'Je to dvor, vraví Eva (Claude, 5. 1. 2027):\nJán', 'Dvor (Claude) a plot (Claude, 5. 1. 2027):\nJán', 'Dvor (5. 1. 2027, Claude):\nJán', 'Dvor (Claude o liste z 1. 5. 1975, 5. 1. 2027):\nJán'])
      expect(edit(`Babka\n\n${old}\n\nDedo`, old, 'Je to záhrada')).toBe('Babka\n\nPoznámka (Claude, 3. 1. 2027):\nJe to záhrada\n\nDedo');
  });

  it('keeps the whole heading, and changes only the date that Claude wrote it', () => {
    for (const [old, now] of [
      ['Kontext z listu (list z 1. 5. 1975, Claude 22. 12. 2026):', 'Kontext z listu (list z 1. 5. 1975, Claude 3. 1. 2027):'], ['Poznámka (Claude, 22. 12. 2026) k fotke:', 'Poznámka (Claude, 3. 1. 2027) k fotke:'],
      ['Kontext (z albumu) (doplnil Claude 1.2.2026):', 'Kontext (z albumu) (doplnil Claude 3. 1. 2027):'], ['(Claude 5.1.2027)', '(Claude 3. 1. 2027)'], ['(Claude, 5. 1. 2027):', '(Claude, 3. 1. 2027):'],
    ]) expect(edit(`${old}\nDvor.`, `${old}\nDvor.`, 'Záhrada')).toBe(`${now}\nZáhrada`);
  });

  it('keeps the wording of a heading whose text begins on the same line', () => {
    for (const [old, now] of [
      ['Text na rube (Claude, 22. 12. 2026): Ján 1950', 'Text na rube (Claude, 3. 1. 2027): Ján 1951'], ['Poznámka (Claude, 5. 1. 2027): je to dvor a vľavo:\nJán', 'Poznámka (Claude, 3. 1. 2027): Ján 1951'],
      ['Kontext (z albumu) (Claude, 5. 1. 2027) : dvor, plot.\nJán', 'Kontext (z albumu) (Claude, 3. 1. 2027) : Ján 1951'], ['Je to dvor, vraví Eva (Claude, 5. 1. 2027): plot', 'Poznámka (Claude, 3. 1. 2027):\nJán 1951'],
    ]) expect(edit(old, old, 'Ján 1951')).toBe(now);
    expect(add('', 'Text na rube (Claude, 1. 1. 2027): Ján 1950')).toBe('Text na rube (Claude, 3. 1. 2027):\nJán 1950');
  });

  it('leaves no stray sign of a bold heading, and keeps lists and signs that belong together', () => {
    for (const old of ['**Poznámka (Claude, 5. 1. 2027):**\nDvor', '**Poznámka (Claude, 5. 1. 2027):** Dvor']) expect(edit(old, old, 'Záhrada')).toBe('Poznámka (Claude, 3. 1. 2027):\nZáhrada');
    expect(edit(OWN, OWN, 'Poznámka (Claude, 3. 1. 2027):\n* Dvor\n* Plot')).toBe('Poznámka (Claude, 3. 1. 2027):\n* Dvor\n* Plot');
    for (const [old, now] of [['**Poznámka** k img_100 (Claude, 5. 1. 2027):', '**Poznámka** k img_100 (Claude, 3. 1. 2027):'], ['**Poznámka (Claude, 5. 1. 2027)**:', '**Poznámka (Claude, 3. 1. 2027)**:']])
      expect(edit(`${old}\nDvor`, `${old}\nDvor`, 'Záhrada')).toBe(`${now}\nZáhrada`);
  });

  it('replaces one clear heading that the new text brings', () => {
    for (const heading of ['Poznámka (Claude, 3. 1. 2027):\n', 'Oprava (doplnil Claude, 1. 1. 2027):\n', '(Claude 1.1.2027)\n', 'Oprava (Claude, 1. 1. 2027): ']) expect(edit(OWN, OWN, `${heading}Záhrada`)).toBe('Poznámka (Claude, 3. 1. 2027):\nZáhrada');
    expect(() => edit(OWN, OWN, 'Poznámka (Claude, 3. 1. 2027):')).toThrow('empty');
  });

  it.each(['Oprava (upravil Claude):\nZáhrada', 'Kontext (doplnil Claude)\nZáhrada', 'Poznámka (Claude):\nZáhrada', 'Poznámka (Claude, 2027-01-03):\nZáhrada', 'Záhrada\n\nPoznámka (Claude, 1. 1. 2027):\nPlot', 'Záhrada (Claude, 3. 1. 2027)\nVľavo Ján', 'Záhrada (Claude, 3. 1. 2027)',
    'Kontext (zo skenu, Claude):\nZ', 'Prvá (Claude, 1. 1. 2027):\nDvor\n\nDruhá (Claude, 1. 1. 2027):\nPlot', 'Oprava {Claude, 1. 1. 2027}:\nZáhrada', 'Oprava (Claude, 1. 1. 2027): Záhrada (Claude)', 'Dvor (podľa Claude)', 'Oprava (Claude (3. 1. 2027)):\nZáhrada', 'Oprava [Claude, 3. 1. 2027]:\nZáhrada',
    '**Poznámka (Claude, 3. 1. 2027):**\nZáhrada', '**Poznámka (Claude, 3. 1. 2027):** Záhrada', '__(Claude, 3. 1. 2027):__\nZáhrada', '*Poznámka (Claude, 3. 1. 2027): Záhrada*'])('refuses new text with an unclear or second heading: %j', text => {
    expect(() => edit(OWN, OWN, text)).toThrow(/text without a heading/);
    expect(() => add('Babka', text)).toThrow(/text without a heading/);
  });

  it('whatever the notes look like, the rest stays, the old text goes, and there is one heading', () => {
    let seed = 7;
    const pick = <T,>(items: T[]) => items[(seed = seed * 48271 % 2147483647) % items.length];
    const heads = ['Poznámka (Claude, 22. 12. 2026):\n', '(Claude 5.1.2027) ', '(Claude 5.1.2027)\r\n', 'Kontext (list z 1. 5. 1975, Claude 22. 12. 2026) k fotke:\n', 'STARÉ (Claude, 5. 1. 2027)\n', 'STARÉ (Claude, 5. 1. 2027), ', 'Poznámka (Claude, 5. 1. 2027): STARÉ:\n', 'Kontext (5. 1. 2027, Claude):\n'];
    const persons = ['Babka: dvor ', '  Dedo (1950)\r\nEva', 'Vraví Claude', 'Dvor (podľa Claude)', '\tTeta\n Ján'], gaps = ['\n\n', '\r\n\r\n', '\n \t\n\n', '\r\n  \r\n'], texts = ['NOVÉ', 'NOVÉ\n\nNOVÉ: áno', '(NOVÉ) 1. 5. 1975:\r\nNOVÉ', 'Oprava (Claude, 1. 1. 2027):\nNOVÉ'];
    for (let run = 0; run < 2000; run++) {
      const own = `${pick(heads)}STARÉ${pick(['', '\nSTARÉ:', '\r\nSTARÉ (1960)'])}`, before = pick(['', pick(persons) + pick(gaps), pick(persons) + pick(gaps) + pick(persons) + pick(gaps)]), after = pick(['', pick(gaps), pick(gaps) + pick(persons)]);
      const notes = edit(before + own + after, own, pick(texts)), result = notes.slice(before.length, notes.length - after.length);
      expect(notes).toBe(before + result + after);
      expect(result).not.toMatch(/STARÉ|\n\s*\n|Oprava/);
      expect(result.match(/Claude/g)).toHaveLength(1);
      expect(result.split(/\r?\n/)[0]).toMatch(/\([^()]*Claude,? 3\. 1\. 2027\)/);
      expect(isClaudesParagraph(result)).toBe(true);
      expect(edit(notes, result, 'INÉ')).toBe(before + result.replace(/NOVÉ[^]*|\(NOVÉ[^]*/, 'INÉ') + after); // it can be changed again
    }
  });

  it('a text with empty lines stays one paragraph, so that it can be changed again', () => {
    const once = edit(`Babka\n\n${OWN}`, OWN, 'Záhrada\n\n \r\n\r\nA plot');
    expect(once).toBe('Babka\n\nPoznámka (Claude, 3. 1. 2027):\nZáhrada\nA plot');
    expect(edit(once, once.slice('Babka\n\n'.length), null)).toBe('Babka');
    expect(add('Babka', 'Dvor\n\nPlot')).toBe('Babka\n\nPoznámka (Claude, 3. 1. 2027):\nDvor\nPlot');
  });

  it('removing leaves no double empty lines', () => {
    expect(edit(`Babka \n\n${OWN}\n\nDedo`, OWN, null)).toBe('Babka \n\nDedo');
    expect(edit(`Babka\n\n${OWN}\n\n\n\nDedo`, OWN, null)).toBe('Babka\n\nDedo');
    expect(edit(`Babka\n\n\n\n${OWN}\n\nDedo`, OWN, null)).toBe('Babka\n\nDedo');
    expect(edit(`${OWN}\n\nDedo\n`, OWN, null)).toBe('Dedo\n');
    expect(edit(`Babka\n\n${OWN}\n\n`, OWN, null)).toBe('Babka');
    expect(edit(OWN, OWN, null)).toBe('');
  });

  it('refuses what a person wrote, what is there twice, and what is not one paragraph', () => {
    for (const persons of ['Písala babka', 'Claude hovorí, že je to dvor.', 'Je to dvor (podľa Claude)']) expect(() => edit(`${persons}\n\n${OWN}`, persons, 'x')).toThrow(/first line.*brackets/);
    // The second part of a block of Claude's cannot be told from what a person wrote below it.
    expect(() => edit(`${OWN}\n\nA plot.`, 'A plot.', null)).toThrow(/after an empty line/);
    expect(() => edit(`${OWN}\n\nA plot.`, `${OWN}\n\nA plot.`, null)).toThrow(/one paragraph/);
    expect(() => edit(`${OWN}\n\nBabka\n\n${OWN}`, OWN, 'x')).toThrow(/2 times/);
    expect(() => edit(`${OWN} Podľa mňa záhrada. Eva`, OWN, 'x')).toThrow(/no such paragraph/);
    expect(() => edit('', OWN, null)).toThrow(/no such paragraph/);
    expect(() => edit(OWN, ' \n ', null)).toThrow(/empty/);
    expect(() => edit(OWN, OWN, ' \n ')).toThrow(/empty/);
    expect(() => edit(OWN, OWN, 'x'.repeat(4001))).toThrow('4000');
    expect(() => edit(OWN, OWN, 'Na fotke je dvor.')).toThrow(/says that already/);
  });

  it('says so when an earlier call already made the change', () => {
    expect(() => edit(edit(OWN, OWN, 'Záhrada'), OWN, 'Záhrada')).toThrow(/new text is already there/);
  });

  it('adds under a heading with the date, unless the text has one', () => {
    expect(add('', ' Dvor ')).toBe('Poznámka (Claude, 3. 1. 2027):\nDvor');
    expect(add('Babka', 'Metadáta (doplnil Claude, 1. 1. 2027):\nDvor')).toBe('Babka\n\nMetadáta (doplnil Claude, 3. 1. 2027):\nDvor'); // written today
  });

  it('refuses the same text twice, from any day and also from before there were headings', () => {
    for (const notes of [OWN, 'Babka\n\nNa fotke je dvor.', 'Metadáta (doplnil Claude, 1. 1. 2020): Na fotke je dvor.'])
      for (const text of ['Na fotke je dvor.', 'Poznámka (Claude, 3. 1. 2027):\nNa fotke je dvor.']) expect(() => add(notes, text)).toThrow('already contain');
    for (const notes of ['Dvor\n\nPlot', 'Dvor\r\n\r\nPlot', add('', 'Dvor\n\nPlot')]) expect(() => add(notes, 'Dvor\n\nPlot')).toThrow('already contain');
    expect(() => add('Va\u0301za', 'V\u00e1za')).toThrow('already contain');
    expect(add('Va\u0301za', 'Dvor')).toMatch(/^Va\u0301za\n/); // compared so, not stored so
    for (const empty of [' ', 'Poznámka (Claude, 3. 1. 2027):']) expect(() => add('Babka', empty)).toThrow('empty');
  });
});
