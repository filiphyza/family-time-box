import { describe, expect, it } from 'vitest';
import { toArchivePhoto } from '../src/archive';
import { archiveOverview, confirmedPeople, familyTreeView, listPeople, personDetail, photoDetail, searchPhotos, suggestedPeople } from '../src/queries';
import { rawPhotos, tree } from './fixtures';

const photos = rawPhotos.map(photo => toArchivePhoto(structuredClone(photo)));
const byId = (id: string) => photos.find(photo => photo.id === id)!;

describe('archive photos', () => {
  it('drops embeddings and scene fingerprints but keeps the detected face count', () => {
    const photo = byId('p1') as Record<string, unknown>;
    expect(photo.faceRecognition).toBeUndefined();
    expect(photo.similarityIndex).toBeUndefined();
    expect(photo.duplicateCheck).toBeUndefined();
    expect(photo.isRestoring).toBeUndefined();
    expect(photo.detectedFaceCount).toBe(3);
    expect(JSON.stringify(photos)).not.toContain('embedding');
  });

  it('keeps AI-added names out of the confirmed people', () => {
    expect(confirmedPeople(byId('p2'))).toEqual(['Pavol Hyža']);
    expect(suggestedPeople(byId('p2'))).toEqual(['Ján Hyža']);
  });
});

describe('searchPhotos', () => {
  const ids = (result: ReturnType<typeof searchPhotos>) => result.photos.map(photo => photo.id);

  it('matches words without accents or case', () => {
    expect(ids(searchPhotos(photos, tree, { text: 'skolka SENICI' }))).toEqual(['p1']);
  });

  it('finds a person by name or id, confirmed tags only', () => {
    expect(ids(searchPhotos(photos, tree, { person: 'jan' }))).toEqual(['p4']);
    expect(ids(searchPhotos(photos, tree, { person: 'Jan Hyza' }))).toEqual(['p4']);
    expect(ids(searchPhotos(photos, tree, { person: 'filip' }))).toEqual(['p1', 'p4']);
  });

  it('matches names that are not in the tree and says so', () => {
    const result = searchPhotos(photos, tree, { person: 'Teta Mária' });
    expect(ids(result)).toEqual(['p4']);
    expect(result.note).toContain('not in the family tree');
  });

  it('filters partial-date ranges by overlap and leaves out undated photos', () => {
    expect(ids(searchPhotos(photos, tree, { dateFrom: '1990', dateTo: '1994' }))).toEqual(['p1']);
    expect(ids(searchPhotos(photos, tree, { dateFrom: '1962-07', dateTo: '1962-07' }))).toEqual(['p2']);
    expect(ids(searchPhotos(photos, tree, { dateFrom: '1995-12-24' }))).toEqual(['p4']);
    expect(() => searchPhotos(photos, tree, { dateFrom: '24.12.1995' })).toThrow(/YYYY/);
  });

  it('finds gaps', () => {
    expect(ids(searchPhotos(photos, tree, { undated: true }))).toEqual(['p3']);
    expect(ids(searchPhotos(photos, tree, { withoutPeople: true }))).toEqual(['p3']);
    expect(ids(searchPhotos(photos, tree, { withUnnamedFaces: true }))).toEqual(['p1', 'p3']);
    expect(ids(searchPhotos(photos, tree, { withPendingSuggestions: true }))).toEqual(['p2']);
  });

  it('sorts by date with undated last, and pages', () => {
    expect(ids(searchPhotos(photos, tree, {}))).toEqual(['p2', 'p1', 'p4', 'p3']);
    expect(ids(searchPhotos(photos, tree, { sort: 'date_desc' }))).toEqual(['p4', 'p1', 'p2', 'p3']);
    expect(ids(searchPhotos(photos, tree, { sort: 'uploaded' }))).toEqual(['p4', 'p3', 'p2', 'p1']);
    const page = searchPhotos(photos, tree, { limit: 2, offset: 1 });
    expect(ids(page)).toEqual(['p1', 'p4']);
    expect(page).toMatchObject({ total: 4, nextOffset: 3 });
  });
});

describe('photoDetail', () => {
  it('separates unconfirmed AI suggestions from confirmed data', () => {
    const detail = photoDetail(byId('p2'), tree);
    expect(detail.people).toEqual([{ name: 'Pavol Hyža', label: 'Pavol Hyža (1931 - 2004)', personId: 'palo' }]);
    expect(detail.faceTags.map(tag => tag.name)).toEqual(['Pavol Hyža']);
    // The stored location suggestion "Senica" was replaced by the family's "Bratislava", so, as in the
    // app, it no longer counts; only the face is still pending.
    expect(detail.location).toBe('Bratislava');
    expect(detail.unconfirmedAiSuggestions).toEqual({
      faces: [{ faceTagId: 't4', name: 'Ján Hyža', label: 'Ján Hyža (1960 - ?)', personId: 'jan', position: { xPercent: 20, yPercent: 50 } }],
    });
    expect(detail.images).toMatchObject({ restored: true, thumbnail: false, original: true });
  });

  it('counts unnamed faces', () => {
    expect(photoDetail(byId('p1'), tree)).toMatchObject({ detectedFaces: 3, unnamedFaces: 1 });
  });
});

describe('people', () => {
  it('lists the tree with relationships to the owner and photo counts', () => {
    const result = listPeople(photos, tree);
    expect(result.seenFrom).toEqual({ id: 'filip', name: 'Filip Hyža' });
    const palo = result.people.find(person => person.id === 'palo')!;
    expect(palo).toMatchObject({ relationship: 'Grandfather', photoCount: 1, label: 'Pavol Hyža (1931 - 2004)', born: '1931', died: '2004' });
    expect(result.taggedButNotInTree).toEqual([{ name: 'Teta Mária', photoCount: 1 }]);
  });

  it('describes a person with kin, maiden name and photos', () => {
    const anna = personDetail(photos, tree, 'Anna Hyžová');
    expect(anna).toMatchObject({ maidenName: 'Kudláčová', relationship: 'Grandmother' });
    expect(anna.partners.map(person => person.name)).toEqual(['Pavol Hyža']);
    expect(anna.children.map(person => person.name)).toEqual(['Ján Hyža']);

    const jan = personDetail(photos, tree, 'jan');
    expect(jan.parents.map(person => person.id).sort()).toEqual(['anna', 'palo']);
    expect(jan.photos).toMatchObject({ count: 1, years: '1995–1995', unconfirmedSuggestedCount: 1 });
  });

  it('answers how one person is related to another', () => {
    expect(personDetail(photos, tree, 'filip', { relativeTo: 'palo' }).relationshipAsSeenFrom)
      .toEqual({ person: 'Pavol Hyža', relationship: 'Grandson' });
    expect(personDetail(photos, tree, 'roman', { relativeTo: 'filip' }).relationshipAsSeenFrom?.relationship).toBe('Not connected');
  });

  it('rejects unknown people', () => {
    expect(() => personDetail(photos, tree, 'Nobody')).toThrow(/list_people/);
  });
});

describe('family tree and overview', () => {
  it('narrows the tree around a person', () => {
    const view = familyTreeView(photos, tree, { focus: 'filip', steps: 1 });
    expect(view.people.map(person => person.id).sort()).toEqual(['eva', 'filip', 'jan']);
    expect(view.families).toContainEqual({ parents: ['Ján Hyža (1960 - ?)', 'Eva Hyžová (? - ?)'], children: ['Filip Hyža (1989 - ?)'] });
    expect(familyTreeView(photos, tree).peopleCount).toBe(6);
  });

  it('summarises coverage and gaps', () => {
    const overview = archiveOverview(photos, tree, 'test');
    expect(overview).toMatchObject({
      photos: 4,
      familyTree: { people: 6, families: 2, seenFrom: 'Filip Hyža' },
      dates: { dated: 3, undated: 1, earliestYear: 1962, latestYear: 1995, byDecade: { '1960s': 1, '1990s': 2 } },
      gaps: { withoutPeople: 1, withUnnamedFaces: 2, withPendingAiSuggestions: 1 },
      restored: 1,
    });
    expect(overview.topPeople[0]).toEqual({ name: 'Filip Hyža', photos: 2 });
    expect(overview.topLocations[0]).toEqual({ location: 'Senica', photos: 2 });
  });
});
