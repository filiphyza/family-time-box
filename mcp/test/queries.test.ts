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

/** p1 and p2 are in a series; p1 also has a second scan, file details and has to be scanned again. */
const inSeries = photos.map(photo => photo.id === 'p1' ? { ...photo, series: { id: 's1', name: 'Výlet do Vzorova', cover: true }, needsRescan: true, originalRevision: 'rev.1',
  originalUrl: 'https://storage.example/shown?token=secret',
  otherScans: [{ id: 'scan-2', fileName: 'druhy.jpg', width: 800, height: 600, originalUrl: 'https://storage.example/other?token=secret', restoredUrl: 'https://storage.example/restored?token=secret' }, { id: 'scan-3', fileName: 'treti.jpg', needsRescan: true, originalUrl: 'https://storage.example/third?token=secret' }],
  fileDetails: { 'rev.1': { comment: 'Na lyžiach vo Vzorove' }, 'scan-2': { back: 'Na rube: Ján Vzor' }, gone: { comment: 'zabudnuté' } } }
  : photo.id === 'p2' ? { ...photo, series: { id: 's1', name: 'Výlet do Vzorova' }, needsRescan: false } : photo);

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

  it('filters by series and by scans to be made again', () => {
    expect(ids(searchPhotos(inSeries, tree, { series: 's1' }))).toEqual(['p2', 'p1']);
    expect(ids(searchPhotos(inSeries, tree, { series: 'vylet do VZOROVA' }))).toEqual(['p2', 'p1']);
    const none = searchPhotos(inSeries, tree, { series: 'Svadba' }); // not the photos without a series
    expect(ids(none)).toEqual([]);
    expect(none.note).toContain('no series "Svadba"');
    expect(ids(searchPhotos(inSeries, tree, { needsRescan: true }))).toEqual(['p1']);
    expect(ids(searchPhotos(inSeries, tree, { needsRescan: false }))).toEqual(['p2', 'p4', 'p3']);
    const twice = inSeries.map(photo => photo.id === 'p4' ? { ...photo, series: { id: 's2', name: 'Výlet do Vzorova' } } : photo);
    expect(() => searchPhotos(twice, tree, { series: 'Výlet do Vzorova' })).toThrow(/s1.*s2.*Use the id/);
    expect(ids(searchPhotos(twice, tree, { series: 's2' }))).toEqual(['p4']);
  });

  it('says the series and the need of a new scan in the summaries', () => {
    const [p2, p1] = searchPhotos(inSeries, tree, { series: 's1' }).photos;
    expect(p1).toMatchObject({ series: { id: 's1', name: 'Výlet do Vzorova', cover: true }, needsRescan: true });
    expect(p2.series).toEqual({ id: 's1', name: 'Výlet do Vzorova', cover: false });
    expect(p2).not.toHaveProperty('needsRescan');
  });

  it('finds what the files of its scans say, but not of a scan that is gone', () => {
    const found = (text: string) => ids(searchPhotos(inSeries, tree, { text }));
    expect(found('lyziach vzorove')).toEqual(['p1']); // comment
    expect(found('na rube')).toEqual(['p1']); // of the other scan
    expect(found('zabudnute')).toEqual([]);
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

  it('has the series, the scans and their file details, without addresses', () => {
    const detail = JSON.parse(JSON.stringify(photoDetail(inSeries.find(({ id }) => id === 'p1')!, tree)));
    expect(detail).toMatchObject({ series: { id: 's1', name: 'Výlet do Vzorova', cover: true }, needsRescan: true, fileDetails: { comment: 'Na lyžiach vo Vzorove' } });
    expect(detail.otherScans).toEqual([
      { scanId: 'scan-2', fileName: 'druhy.jpg', width: 800, height: 600, needsRescan: false, fileDetails: { back: 'Na rube: Ján Vzor' } },
      { scanId: 'scan-3', fileName: 'treti.jpg', needsRescan: true },
    ]);
    expect(JSON.stringify(detail)).not.toMatch(/https?:|secret/);
    const plain = photoDetail(byId('p3'), tree);
    expect(plain.needsRescan).toBe(false);
    for (const field of ['series', 'fileDetails', 'otherScans']) expect(plain).not.toHaveProperty(field);
  });

  it('finds the details of an old photo, whose scan has no name of its own', () => {
    expect(photoDetail({ ...byId('p3'), fileDetails: { 'p3-legacy-v1': { title: 'Vzorov' } } }, tree).fileDetails).toEqual({ title: 'Vzorov' });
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
