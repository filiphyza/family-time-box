import { test, expect } from '@playwright/test';
import { loadSource } from './metadata-files.mjs';

const { downloadDetails } = await loadSource('utils/downloadDetails.ts');
const { addPhotoPerson, createPeopleDirectory, relinker, removePhotoFaceTag, removePhotoPerson } = await loadSource('utils/personDirectory.ts');
const { keywordParts, suggestionsFromFile, toFileDetails } = await loadSource('utils/fileDetails.ts');

const tree = { rootId: null, families: [], people: [{ id: 'jan', name: 'Ján Vzor (1920)', birthDate: '1920' }, { id: 'eva', name: 'Eva Vzorová' }, { id: 'ivan1', name: 'Ivan Vzor' }, { id: 'ivan2', name: 'Ivan Vzor' }] };
const directory = createPeopleDirectory(tree, [], 'sk');
const base = { id: 'p1', originalUrl: 'o', fileName: 'a.jpg', uploadDate: 1, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false };
const photoWith = ({ file, ...fields } = {}) => ({ ...base, ...fields, ...(file ? { fileDetails: { 'p1-legacy-v1': file } } : {}) });
const made = (fields, shown = 'original', language = 'sk') => downloadDetails(photoWith(fields), directory, shown, language);
const suggestion = value => ({ value, sourcePhotoIds: [], suggestedBy: 'Claude' });
const face = (id, x, y, width, height) => ({ id, x, y, width, height, confidence: 1, embedding: [] });
const recognition = (...faces) => ({ faceRecognition: { modelId: 'm', faces } });
const APP = 'Family Time Box foto: p1';

test('a photo without details has only its mark', () => {
  expect(made()).toStrictEqual({ keywords: [APP], people: [], faces: [], enhanced: false });
});

for (const [description, title] of [
  ['Na dvore. Eva spí.', 'Na dvore.'], ['Kto je to? Asi Eva.', 'Kto je to?'], ['Na dvore\nEva spí', 'Na dvore'], ['  \n Žatva  ', 'Žatva'], ['Žatva 1975. Eva spí.', 'Žatva 1975.'],
  ['Dňa 5. Marec ešte trval. Eva spí.', 'Dňa 5. Marec ešte trval.'], ['Pri kostole sv. Jána vo Vzorove. Eva spí.', 'Pri kostole sv. Jána vo Vzorove.'], ['E. Vzorová a J. Vzor. Svadba.', 'E. Vzorová a J. Vzor.'],
  ['Eva spí… Ján nie.', 'Eva spí…'], ['„Kde si?“ Eva volá.', '„Kde si?“'], ['na 3.5 metra a potom', 'na 3.5 metra a potom'],
]) test(`the title is the first sentence: ${JSON.stringify(description)}`, () => {
  expect(made({ description, file: { title: 'Zo súboru' } })).toMatchObject({ title, comment: `${description.trim()}\nDátum: neznámy` });
});

test('without a description the title is the file\'s, unless a camera wrote it', () => {
  expect(made({ file: { title: ' Žatva ' } }).title).toBe('Žatva');
  expect(made({ file: { title: 'OLYMPUS DIGITAL CAMERA', comment: 'SONY DSC' } })).toStrictEqual({ keywords: [APP], people: [], faces: [], enhanced: false, imported: { title: 'OLYMPUS DIGITAL CAMERA', comment: 'SONY DSC' } });
});

test('the comment has description, date, back and the original comment, in this order', () => {
  const file = { comment: 'Eva s kravou', back: 'Pre babku' }, fields = { description: 'Na dvore.', dateOfPhoto: '1989-03', file };
  expect(made(fields).comment).toBe('Na dvore.\nDátum: marec 1989\nNa rube: Pre babku\nPôvodný komentár: Eva s kravou');
  expect(made({ ...fields, file: { ...file, byClaude: true } }).comment).toBe('Na dvore.\nDátum: marec 1989\nNa rube: Pre babku\nKomentár (doplnil Claude): Eva s kravou');
  expect(made({ dateOfPhoto: '1989' }).comment).toBe('Dátum: 1989');
  expect(made({ dateOfPhoto: '1989-03-05', unconfirmed: { date: true } }).comment).toBe('Dátum: 5. marca 1989 (?)');
});

for (const [what, comment, fields, kept] of [
  ['the same words', 'NA DVORE', {}, false], ['a part of the description', 'dvore', {}, false], ['only a part of a word', 'dvor', {}, true], ['the date as well', '1989 – Na dvore', {}, false],
  ['a date less exact', 'v roku 1989', { dateOfPhoto: '1989-03' }, false], ['another date', '1988 – Na dvore', {}, true], ['a guess at what the family knows', 'cca 1989', {}, true],
  ['the same guess', 'cca 1989', { unconfirmed: { date: true } }, false], ['a date that is only suggested here', '1989', { aiMetadata: { dateOfPhoto: suggestion('1989') } }, true], ['no word at all', ' ??? ', {}, false],
]) test(`the original comment is written when it says something else: ${what}`, () => {
  expect(made({ description: 'Na dvore.', dateOfPhoto: '1989', file: { comment }, ...fields }).comment.includes('Pôvodný komentár: ')).toBe(kept);
});

for (const [what, fields] of [
  ['a year in the description', { description: 'Babka spomínala na vojnu v roku 1944. Fotené neskôr.' }],
  ['a date that is only suggested', { description: 'Stretnutie rodákov, založené 1921', dateOfPhoto: '1950', aiMetadata: { dateOfPhoto: suggestion('1950') } }],
  ['a line in the description like the app\'s own', { description: 'Opis.\nDátum: 1911' }], ['only such a line', { description: 'Dátum: 1911' }], ['another such line', { description: 'Na rube: 1911' }],
  ['text on the back', { file: { back: 'Pre babku, 1950' } }], ['a comment of the file', { description: 'Na dvore.', file: { comment: 'V roku 1944' } }],
]) test(`a photo without a confirmed date says so, and an upload takes no other year for it: ${what}`, () => {
  const { comment, ...first } = made(fields), uploaded = { title: first.title, comment, keywords: first.keywords }, said = suggestionsFromFile(uploaded);
  expect(comment.split('\n').filter(line => line === 'Dátum: neznámy')).toHaveLength(1);
  expect(JSON.stringify({ ...first, comment, imported: undefined })).not.toMatch(/1950(?<!babku, 1950)/);
  expect(said.dateOfPhoto).toBe('');
  expect(said.unconfirmed).toBeUndefined();
  // Uploaded and downloaded once more, with the description confirmed.
  const { description } = photoWith(fields), again = made({ description, file: { ...uploaded, back: fields.file?.back } }).comment;
  expect(again).toBe(comment);
});

test('the line for no date is only written beside another text, and never beside a date', () => {
  expect(made({ dateOfPhoto: '1950', aiMetadata: { dateOfPhoto: suggestion('1950') } })).toStrictEqual({ keywords: [APP], people: [], faces: [], enhanced: false });
  expect(made({ description: 'Na dvore.', file: { back: 'Pre babku', comment: 'Eva' } }).comment).toBe('Na dvore.\nDátum: neznámy\nNa rube: Pre babku\nPôvodný komentár: Eva');
  expect(made({ description: 'Na dvore.', dateOfPhoto: '1950', unconfirmed: { date: true } }).comment).toBe('Na dvore.\nDátum: 1950 (?)');
});

test('a comment of an earlier download does not nest', () => {
  const again = (comment, keywords = ['Family Time Box foto: p0'], more = {}) => made({ description: 'Nové.', file: { comment, keywords, ...more } }).comment;
  expect(again('Staré.\nDátum: 1989\nPôvodný komentár: Eva\ns kravou')).toBe('Nové.\nDátum: neznámy\nPôvodný komentár: Eva\ns kravou');
  expect(again('Staré.\r\nKomentár (doplnil Claude): Eva')).toBe('Nové.\nDátum: neznámy\nKomentár (doplnil Claude): Eva');
  expect(again('Staré.\nDátum: 1989')).toBe('Nové.\nDátum: neznámy');
  expect(again('Staré.\nNa rube: Pre babku')).toBe('Nové.\nDátum: neznámy');
  // The scan agent wrote the keyword into many scans, too: without a label of the app the comment is the file's own.
  expect(again('Eva s kravou')).toBe('Nové.\nDátum: neznámy\nPôvodný komentár: Eva s kravou');
  expect(again('Eva, Dátum: 1989')).toBe('Nové.\nDátum: neznámy\nPôvodný komentár: Eva, Dátum: 1989');
  // Claude's mark is gone from every file that the app has written.
  expect(again('Eva', undefined, { byClaude: true })).toBe('Nové.\nDátum: neznámy\nKomentár (doplnil Claude): Eva');
});

test('keywords in their order and form', () => {
  const file = { printSize: '9 × 13,5 cm', originalScan: 'img100', keywords: ['žatva', 'Miesto: Staré', 'Osoba: Oto Vzor', 'Formát: 10x15 cm', 'pôvodný sken: img1', 'Family Time Box foto: p0', 'dátum odhadnutý', 'Leto', 'a; b'] };
  const fields = { location: 'Vzorov; dvor', people: ['Eva Vzorová', 'Ján Vzor (1920)'], series: { id: 's', name: 'Žatva 1975' }, tags: ['leto'], dateOfPhoto: '1975', unconfirmed: { date: true, location: true, people: [{ name: 'Ján Vzor (1920)', personId: 'jan' }] }, file };
  const result = made(fields);
  expect(result.keywords).toEqual(['Miesto: Vzorov, dvor?', 'Osoba: Eva Vzorová', 'Osoba: Ján Vzor?', 'Séria: Žatva 1975', 'leto', 'Formát: 9x13,5 cm', 'pôvodný sken: img100', 'dátum odhadnutý', APP, 'žatva', 'a, b']);
  expect(result).toMatchObject({ place: 'Vzorov; dvor?', people: ['Eva Vzorová', 'Ján Vzor?'], imported: { keywords: file.keywords } });
  expect(made({ file: { printSize: '9 × 13 cm', printSizeCalculated: true } }).keywords).toEqual(['Formát: 9x13 cm (podľa skenu)', APP]);
  expect(keywordParts(['Formát: 9x13 cm (podľa skenu)', 'Formát: 9x13,5 cm']).printSize).toBe('9 × 13 cm');
});

test('what the family corrected or removed stays only in the imported texts', () => {
  const keywords = ['Miesto: Staré', 'Osoba: Oto Vzor', 'Formát: 10x15 cm', 'dátum odhadnutý'], { imported, ...rest } = made({ location: 'Vzorov', people: ['Eva Vzorová'], dateOfPhoto: '1975', file: { title: 'Žatva', keywords } });
  expect(imported).toStrictEqual({ title: 'Žatva', keywords });
  expect(rest.keywords).toEqual(['Miesto: Vzorov', 'Osoba: Eva Vzorová', APP]);
  expect(JSON.stringify(rest)).not.toMatch(/Staré|Oto|10x15|odhadnutý/);
});

test('the series of the file stays out when the family took the photo out of one', () => {
  const file = { keywords: ['Séria: Žatva'] };
  expect(made({ file, notInSeries: [] }).keywords).toEqual(['Séria: Žatva', APP]);
  expect(made({ file, notInSeries: ['s1'] })).toMatchObject({ keywords: [APP], imported: file });
  expect(made({ file, notInSeries: ['s1'], series: { id: 's2', name: 'Leto' } }).keywords).toEqual(['Séria: Leto', APP]);
});

test('suggested values are left out', () => {
  const result = made({
    description: 'Návrh', location: 'Lúka', dateOfPhoto: '1961-02-03', people: ['Eva Vzorová', 'Ján Vzor (1920)', 'Oto Vzor'], unconfirmed: { date: true, location: true },
    aiMetadata: { description: suggestion('Návrh'), location: suggestion('Lúka'), dateOfPhoto: suggestion('1961-02-03') },
    faceTags: [
      { id: 't1', name: 'Ján Vzor (1920)', personId: 'jan', x: 10, y: 10, aiSuggested: true, aiAddedPerson: true },
      { id: 't2', name: 'Eva Vzorová', personId: 'eva', x: 30, y: 30, aiSuggested: true }, // named by the family, only the face is a guess
      { id: 't3', name: 'Oto Vzor', x: 50, y: 50, aiSuggested: true, aiAddedPerson: true }, { id: 't4', name: 'Oto Vzor', x: 60, y: 60 },
    ],
  });
  expect(result).toStrictEqual({ keywords: ['Osoba: Eva Vzorová', 'Osoba: Oto Vzor', APP], people: ['Eva Vzorová', 'Oto Vzor'], faces: [{ name: 'Oto Vzor', x: 0.6, y: 0.6 }], enhanced: false });
});

test('of two people with one name, only the unsure one has the mark', () => {
  const faceTags = [{ id: 'a', name: 'Ivan Vzor', personId: 'ivan1', x: 10, y: 10 }, { id: 'b', name: 'Ivan Vzor', personId: 'ivan2', x: 90, y: 90 }];
  expect(made({ people: ['Ivan Vzor'], faceTags, unconfirmed: { people: [{ name: 'Ivan Vzor', personId: 'ivan2' }] } }).faces.map(({ name }) => name)).toEqual(['Ivan Vzor', 'Ivan Vzor?']);
});

const guess = (id, personId, more = {}) => ({ id, name: 'Ivan Vzor', personId, x: 10, y: 10, aiSuggested: true, ...more });
test('someone entered by hand stays when a suggestion had brought the same name', () => {
  const suggested = photoWith({ people: ['Ivan Vzor'], faceTags: [guess('a', 'ivan2', { aiAddedPerson: true })] }), entered = addPhotoPerson(suggested, { name: 'Ivan Vzor', personId: 'ivan1' }, 5);
  const peopleOf = photo => downloadDetails(photo, directory, 'original', 'sk').people;
  expect(peopleOf(suggested)).toEqual([]);
  expect(peopleOf(entered)).toEqual(['Ivan Vzor']);
  expect(peopleOf({ ...entered, personIds: undefined })).toEqual(['Ivan Vzor']);
  expect(peopleOf({ ...entered, taggedAt: undefined })).toEqual(['Ivan Vzor']);
  expect(peopleOf(addPhotoPerson(suggested, { name: 'ivan vzor' }, 5))).toEqual(['Ivan Vzor']);
  expect(peopleOf(addPhotoPerson(suggested, { name: 'Eva Vzorová', personId: 'eva' }, 5))).toEqual(['Eva Vzorová']);
  expect(peopleOf(removePhotoPerson(entered, 'id:ivan1', directory.index))).toEqual([]);
});

test('an id that the photo got when a namesake joined the tree does not confirm a suggestion', () => {
  const [ivan1, ivan2] = tree.people.slice(2), before = tree.people.slice(0, 3), relinked = photo => relinker(before, tree.people)(photo), peopleOf = photo => downloadDetails(photo, directory, 'original', 'sk').people;
  expect([ivan1.id, ivan2.id]).toEqual(['ivan1', 'ivan2']);
  const suggested = relinked(photoWith({ people: ['Ivan Vzor'], faceTags: [guess('a', 'ivan1', { aiAddedPerson: true })] }));
  expect(suggested.personIds).toEqual(['ivan1']);
  expect(peopleOf(suggested)).toEqual([]);
  expect(peopleOf(addPhotoPerson(suggested, { name: 'Ivan Vzor', personId: 'ivan1' }, 5))).toEqual(['Ivan Vzor']);
  // Both faces are only suggested; the second tag did not bring the name.
  const both = relinker(tree.people, [...tree.people, { id: 'ivan3', name: 'Ivan Vzor' }])(photoWith({ people: ['Ivan Vzor'], faceTags: [guess('a', 'ivan1', { aiAddedPerson: true }), guess('b', 'ivan2')] }));
  expect(both.personIds).toEqual(['ivan1', 'ivan2']);
  expect(peopleOf(both)).toEqual([]);
});

test('who was taken off the photo leaves no trace for a later suggestion', () => {
  const entered = photoWith({ people: ['Eva Vzorová'], taggedAt: { 'name:eva vzorová': 5, 'name:oto vzor': 6 } }), removed = removePhotoPerson(entered, 'id:eva', directory.index);
  expect(removed.taggedAt).toEqual({ 'name:oto vzor': 6 });
  const again = { ...removed, people: ['Eva Vzorová'], faceTags: [{ id: 'e', name: 'Eva Vzorová', personId: 'eva', x: 10, y: 10, aiSuggested: true, aiAddedPerson: true }] };
  expect(downloadDetails(again, directory, 'original', 'sk').people).toEqual([]);
  // A namesake who stays may have been entered under the bare name.
  const both = photoWith({ people: ['Ivan Vzor'], personIds: ['ivan1', 'ivan2'], taggedAt: { 'name:ivan vzor': 5, 'id:ivan2': 6 } });
  expect(removePhotoPerson(both, 'id:ivan2', directory.index)).toMatchObject({ personIds: ['ivan1'], taggedAt: { 'name:ivan vzor': 5 } });
});

test('a name that only suggestions brought is not confirmed when the first of them is dismissed', () => {
  const both = photoWith({ people: ['Ivan Vzor', 'Eva Vzorová'], faceTags: [guess('a', 'ivan1', { aiAddedPerson: true }), guess('b', 'ivan2'), { ...guess('c', 'eva'), name: 'Eva Vzorová' }] }), peopleOf = photo => downloadDetails(photo, directory, 'original', 'sk').people;
  expect(peopleOf(both)).toEqual(['Eva Vzorová']);
  const one = removePhotoFaceTag(both, 'a', directory.index);
  expect(one.faceTags).toEqual([{ ...both.faceTags[1], aiAddedPerson: true }, both.faceTags[2]]);
  expect(peopleOf(one)).toEqual(['Eva Vzorová']);
  expect(removePhotoFaceTag(one, 'b', directory.index)).toMatchObject({ people: ['Eva Vzorová'], faceTags: [both.faceTags[2]] });
  // The same person, suggested for two faces.
  expect(removePhotoFaceTag(photoWith({ people: ['Eva Vzorová'], faceTags: [{ ...guess('a', 'eva', { aiAddedPerson: true }), name: 'Eva Vzorová' }, { ...guess('b', 'eva'), name: 'Eva Vzorová' }] }), 'a', directory.index).faceTags[0].aiAddedPerson).toBe(true);
});

test('a dismissed suggestion hands nothing on when somebody entered the name, or when it did not bring it', () => {
  const both = photoWith({ people: ['Ivan Vzor'], faceTags: [guess('a', 'ivan1', { aiAddedPerson: true }), guess('b', 'ivan2')] });
  const entered = removePhotoFaceTag(addPhotoPerson(both, { name: 'Ivan Vzor' }, 5), 'a', directory.index);
  expect(entered.faceTags).toEqual([both.faceTags[1]]);
  expect(downloadDetails(entered, directory, 'original', 'sk').people).toEqual(['Ivan Vzor']);
  expect(removePhotoFaceTag(both, 'b', directory.index).faceTags).toEqual([both.faceTags[0]]);
  const confirmed = { id: 'b', name: 'Ivan Vzor', personId: 'ivan2', x: 10, y: 10 };
  expect(removePhotoFaceTag(photoWith({ ...both, faceTags: [both.faceTags[0], confirmed] }), 'a', directory.index).faceTags).toEqual([confirmed]);
});

test('the date taken is a whole day, with the time of the camera on the same day', () => {
  const file = { taken: '1989-03-05T07:08:09', camera: { make: 'Vzor' } }, dates = (dateOfPhoto, more = {}) => { const { date, taken } = made({ dateOfPhoto, file, ...more }); return [date, taken]; };
  expect(dates('1989-03')).toEqual(['1989-03', undefined]);
  expect(dates('1989')).toEqual(['1989', undefined]);
  expect(dates('1989-03-05')).toEqual(['1989-03-05', '1989:03:05 07:08:09']);
  expect(dates('1989-03-06')).toEqual(['1989-03-06', '1989:03:06 00:00:00']);
  // Without a date of the app it is only what the camera wrote; it is given back as that.
  expect(dates('')).toEqual([undefined, '1989:03:05 07:08:09']);
  expect(dates('1989-03-05', { aiMetadata: { dateOfPhoto: suggestion('1989-03-05') } })).toEqual([undefined, '1989:03:05 07:08:09']);
  expect(dates('1960-01-01', { file: undefined, aiMetadata: { dateOfPhoto: suggestion('1960-01-01') } })).toEqual([undefined, undefined]);
});

test('what the picture lost comes back; notes and path do not', () => {
  const file = { fileName: 'tajne.tif', path: 'C:\\tajne\\a.tif', author: 'Eva', subject: 'Leto', camera: { make: 'Vzor' }, gps: { latitude: 48, longitude: 19 } };
  const result = made({ notes: 'tajne poznámky', file });
  expect(result).toMatchObject({ author: 'Eva', subject: 'Leto', camera: file.camera, gps: file.gps });
  expect(result).not.toHaveProperty('imported');
  expect(JSON.stringify(result)).not.toContain('tajne');
});

const tag = { id: 't', name: 'Eva Vzorová', x: 32, y: 42 };
const near = (value, expected) => expect(Math.abs(value - expected)).toBeLessThan(0.005);
const box = ({ faces: [found] }, x, y, width, height) => { near(found.x, x); near(found.y, y); near(found.width, width); near(found.height, height); };

test('a face has the middle and size of what was detected', () => {
  box(made({ faceTags: [tag], ...recognition(face('f', 25, 30, 10, 20), face('g', 70, 70, 10, 10)) }), 0.3, 0.4, 0.1, 0.2);
});

test('a tag without a detected face has no width and height', () => {
  expect(made({ faceTags: [tag], ...recognition(face('g', 70, 70, 10, 10)) }).faces).toStrictEqual([{ name: 'Eva Vzorová', x: 0.32, y: 0.42 }]);
});

test('faces on an enhanced version that is cropped or turned', () => {
  const photo = frame => ({ restoredUrl: 'r', restoredFrame: frame, people: ['Eva Vzorová', 'Oto Vzor'], faceTags: [tag, { id: 'u', name: 'Oto Vzor', x: 95, y: 95 }], ...recognition(face('f', 25, 30, 10, 20)) });
  const cropped = made(photo({ x: 20, y: 10, width: 50, height: 80 }), 'restored');
  box(cropped, 0.2, 0.375, 0.2, 0.25);
  expect(cropped).toMatchObject({ enhanced: true, people: ['Eva Vzorová', 'Oto Vzor'] });
  expect(cropped.faces).toHaveLength(1);
  const turned = made(photo({ x: 10, y: 10, width: 80, height: 80, turns: 1 }), 'restored'); // clockwise: x becomes 100 - y
  box(turned, 0.625, 0.25, 0.25, 0.125);
  expect(turned.faces).toHaveLength(1);
  expect(made(photo({ x: 20, y: 10, width: 50, height: 80 })).faces).toHaveLength(2); // the original shows everyone
});

test('faces on an enhanced version that is upside down or turned to the left', () => {
  const turnedBy = turns => made({ restoredUrl: 'r', restoredFrame: { x: 20, y: 10, width: 70, height: 80, turns }, faceTags: [tag, { id: 'u', name: 'Oto Vzor', x: 95, y: 5 }], ...recognition(face('f', 25, 30, 10, 20)) }, 'restored');
  box(turnedBy(2), 50 / 70, 0.625, 10 / 70, 0.25);
  expect(turnedBy(2).faces).toHaveLength(1);
  box(turnedBy(3), 20 / 70, 0.75, 20 / 70, 0.125);
  expect(turnedBy(3).faces).toHaveLength(1);
});

test('a face that is cut by the edge ends there', () => {
  box(made({ restoredUrl: 'r', restoredFrame: { x: 28, y: 0, width: 50, height: 100 }, faceTags: [tag], ...recognition(face('f', 25, 30, 10, 20)) }, 'restored'), 0.07, 0.4, 0.14, 0.2);
});

test('the enhanced version is only named so when there is one', () => {
  expect(made({ restoredUrl: 'r' }, 'original').enhanced).toBe(false);
  expect(made({ restoredUrl: 'r' }, 'restored').enhanced).toBe(true);
  expect(made({}, 'restored').enhanced).toBe(false);
});

const months = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0'));
test('uploaded again, a download gives the same date and place', () => {
  for (const date of ['1989', ...months.flatMap(month => [`1989-${month}`, `1989-${month}-05`])]) for (const unsure of [false, true]) {
    const file = { comment: 'cca 1950, v lete', back: 'Dátum: 1960', title: '1970', keywords: ['Miesto: Staré'], commentSource: 'ImageDescription' };
    const { title, comment, keywords } = made({ description: 'Dom z roku 1901. Asi 1975 zbúraný.', dateOfPhoto: date, location: 'Vzorov', unconfirmed: { date: unsure, location: unsure }, file });
    const { dateOfPhoto, location, unconfirmed, aiMetadata } = suggestionsFromFile({ title, comment, keywords });
    expect([dateOfPhoto, location, unconfirmed]).toEqual([date, 'Vzorov', unsure ? { date: true, location: true } : undefined]);
    expect(aiMetadata.dateOfPhoto).toBeUndefined();
  }
});

test('the line with the date counts only in a file from the app', () => {
  const comment = 'Dom z roku 1901.\nDátum: 1989';
  expect(suggestionsFromFile({ comment }).dateOfPhoto).toBe('');
  expect(suggestionsFromFile({ comment: comment.replace('\n', '\r\n'), keywords: [APP] })).toMatchObject({ dateOfPhoto: '1989', description: 'Dom z roku 1901.' });
  expect(suggestionsFromFile({ comment: 'Dátum: neurčený\nNa dvore 1975', keywords: [APP] }).dateOfPhoto).toBe('1975');
  expect(suggestionsFromFile({ comment: 'Na dvore 1975\r\nDátum: neznámy\r\nNa rube: 1980', keywords: [APP] })).toMatchObject({ dateOfPhoto: '', description: 'Na dvore 1975' });
});

const again = (fields, more = {}) => { const { title, comment, keywords } = made(fields); return suggestionsFromFile({ title, comment, keywords, ...more }); };
for (const [description, dateOfPhoto] of [['Na dvore.\nNa rube: 1950', '1975'], ['Dom.\nPôvodný komentár: vraj 1930', '1975-02-03'], ['Na rube: 1950', '1975'], ['Dom.\nDátum: 1950\nNa rube: 1960', '1975'], ['Dom.\nDátum: 1950\nNa rube: 1960', '']])
  test(`a description may have lines like those of the app: ${JSON.stringify(description)} ${dateOfPhoto}`, () => { expect(again({ description, dateOfPhoto }).dateOfPhoto).toBe(dateOfPhoto); });

test('the date line is also found after another label', () => {
  expect(suggestionsFromFile({ comment: 'Na dvore.\nNa rube: 1950\nDátum: 1975', keywords: [APP] })).toMatchObject({ dateOfPhoto: '1975', description: 'Na dvore.' });
});

test('an undated photo stays undated when it is uploaded again', () => {
  expect(again({ description: 'Na dvore.', file: { back: 'Pre babku 1960' } })).toStrictEqual({ dateOfPhoto: '', description: 'Na dvore.', aiMetadata: { description: { value: 'Na dvore.', sourcePhotoIds: [], suggestedBy: 'file' } } });
  expect(again({ file: { back: 'Pre babku', comment: 'Eva s kravou' } })).toStrictEqual({ dateOfPhoto: '', description: '' });
  expect(again({ file: { title: '1970', back: 'Pre babku' } })).toStrictEqual({ dateOfPhoto: '', description: '' });
  // Lines of other texts that look like the app's own.
  expect(again({ file: { back: 'Pre babku\nDátum: 1960', comment: 'Eva\nDátum: 1950' } }).dateOfPhoto).toBe('');
  // What a camera wrote is still offered, and Claude's own files are read as before.
  expect(again({ file: { back: 'Pre babku' } }, { taken: '1989-03-05T07:08:09' }).aiMetadata.dateOfPhoto.value).toBe('1989-03-05');
  expect(suggestionsFromFile({ comment: 'Na dvore 1975\nNa rube: Eva', keywords: [APP], byClaude: true }).dateOfPhoto).toBe('1975');
});

// --- The labels are written in the language of the app and read in both.

const LANGUAGES = ['sk', 'en'], IN_ENGLISH = 'Family Time Box photo: p1';
const inEnglish = fields => made(fields, 'original', 'en');
const FULL = {
  description: 'Na dvore.\nEva spí.', location: 'Vzorov', people: ['Eva Vzorová', 'Ján Vzor (1920)'], series: { id: 's', name: 'Žatva' }, tags: ['leto'], unconfirmed: { location: true, people: [{ name: 'Ján Vzor (1920)', personId: 'jan' }] },
  file: { printSize: '9 × 13,5 cm', printSizeCalculated: true, originalScan: 'img100', back: 'Pre babku', comment: 'Eva s kravou', keywords: ['voz', 'Miesto: Staré', 'Place: Old', 'Osoba: Oto Vzor', 'Person: Oto Vzor', 'Family Time Box foto: p0'] },
};
const unsureDate = { ...FULL, unconfirmed: { ...FULL.unconfirmed, date: true } };

test('all keywords in English, and the same photo in Slovak', () => {
  expect(inEnglish({ ...unsureDate, dateOfPhoto: '1989-07-15' }).keywords).toEqual(['Place: Vzorov?', 'Person: Eva Vzorová', 'Person: Ján Vzor?', 'Series: Žatva', 'leto', 'Print size: 9x13,5 cm (from the scan)', 'original scan: img100', 'date estimated', IN_ENGLISH, 'voz']);
  expect(made({ ...unsureDate, dateOfPhoto: '1989-07-15' }).keywords).toEqual(['Miesto: Vzorov?', 'Osoba: Eva Vzorová', 'Osoba: Ján Vzor?', 'Séria: Žatva', 'leto', 'Formát: 9x13,5 cm (podľa skenu)', 'pôvodný sken: img100', 'dátum odhadnutý', APP, 'voz']);
  expect(inEnglish({ file: { printSize: '9 × 13 cm' } }).keywords).toEqual(['Print size: 9x13 cm', IN_ENGLISH]);
});

for (const [dateOfPhoto, english, slovak] of [['1989-07-15', 'July 15, 1989', '15. júla 1989'], ['1989-07', 'July 1989', 'júl 1989'], ['1989', '1989', '1989'], ['', 'unknown', 'neznámy']]) test(`the whole comment in both languages: ${english}`, () => {
  for (const [fields, mark] of [[FULL, ''], ...(dateOfPhoto ? [[unsureDate, ' (?)']] : [])]) {
    expect(inEnglish({ ...fields, dateOfPhoto }).comment).toBe(`Na dvore.\nEva spí.\nDate: ${english}${mark}\nOn the back: Pre babku\nOriginal comment: Eva s kravou`);
    expect(made({ ...fields, dateOfPhoto }).comment).toBe(`Na dvore.\nEva spí.\nDátum: ${slovak}${mark}\nNa rube: Pre babku\nPôvodný komentár: Eva s kravou`);
  }
  const byClaude = { ...FULL, dateOfPhoto, file: { ...FULL.file, byClaude: true } };
  expect(inEnglish(byClaude).comment).toBe(`Na dvore.\nEva spí.\nDate: ${english}\nOn the back: Pre babku\nComment (added by Claude): Eva s kravou`);
  expect(made(byClaude).comment).toBe(`Na dvore.\nEva spí.\nDátum: ${slovak}\nNa rube: Pre babku\nKomentár (doplnil Claude): Eva s kravou`);
});

test('only the labels depend on the language', () => {
  const fields = { ...unsureDate, dateOfPhoto: '1989-07-15' }, [slovak, english] = LANGUAGES.map(language => { const { keywords: _keywords, comment: _comment, ...rest } = made(fields, 'original', language); return rest; });
  expect(english).toStrictEqual(slovak);
});

/** The photo that an upload of this download becomes when the family confirms what the file says. */
const uploadedAgain = ({ title, comment, keywords }, { description, dateOfPhoto, unconfirmed, series, tags, people, location }) =>
  ({ description, dateOfPhoto, unconfirmed, series, tags, people, location, file: { ...toFileDetails({ title, comment, keywords }, 'a.jpg'), back: 'Pre babku' } });
const meaning = ({ title, comment, keywords }) => {
  const { other, photoId: _photoId, ...parts } = keywordParts(keywords);
  return { ...parts, other: [...other].sort(), said: suggestionsFromFile(toFileDetails({ title, comment, keywords }, 'a.jpg')) };
};
for (const [first, second] of [LANGUAGES, [...LANGUAGES].reverse()]) for (const byClaude of [undefined, true]) for (const [dateOfPhoto, date] of [['1989-07-15', true], ['1989-07', false], ['1989', true], ['', false]])
  test(`downloaded ${first}, ${second}, ${first}: the same without leftovers, ${dateOfPhoto || 'no date'}${date ? ' (?)' : ''}${byClaude ? ', comment by Claude' : ''}`, () => {
    // Not "calculated" here: a keyword does not bring that back. Lines of the texts look like labels; without the app's keyword they are none.
    const file = { ...FULL.file, keywords: FULL.file.keywords.slice(0, -1), printSizeCalculated: undefined, byClaude, comment: 'Eva s kravou\nDátum: 1911\nDate: 1912\nOriginal comment: x\nNa rube: y' };
    const start = { ...FULL, description: 'Na dvore.\nPlace: Brno\nMiesto: Brno', dateOfPhoto, unconfirmed: { ...FULL.unconfirmed, date }, file };
    const plain = (fields, language) => { const result = made(fields, 'original', language); return { ...result, imported: undefined }; };
    const one = plain(start, first), two = plain(uploadedAgain(one, start), second), three = plain(uploadedAgain(two, start), first);
    expect(two).toEqual(plain(start, second));
    expect(three).toEqual(one);
    expect(meaning(two)).toEqual(meaning(one));
    expect(meaning(one).said.dateOfPhoto).toBe(dateOfPhoto);
    // The original comment is complete; the space keeps its lines from being taken for labels.
    expect(two.comment).toContain('Eva s kravou\n Dátum: 1911\n Date: 1912\n Original comment: x\n Na rube: y');
    const lines = { sk: /^(?:Dátum|Na rube|Pôvodný komentár|Komentár \(doplnil Claude\)):/gm, en: /^(?:Date|On the back|Original comment|Comment \(added by Claude\)):/gm };
    expect([two.comment.match(lines[second]).length, two.comment.match(lines[first])]).toEqual([3, null]);
  });

for (const language of LANGUAGES) for (const [description, dateOfPhoto] of [['Dom.\nDátum: 1950', '1975'], ['Dom.\nDate: 1950', '1975'], ['Dom.\nDate: 1950\nOn the back: 1960', ''], ['Dom.\nNa rube: 1950', '1975'], ['Dom.\nOn the back: 1950', '1975-02-03'], ['Dom.\nOriginal comment: 1930\nKomentár (doplnil Claude): 1931', '']])
  test(`lines of the description that look like labels stay in it, ${language}: ${JSON.stringify(description)} ${dateOfPhoto}`, () => {
    const { comment, keywords } = made({ description, dateOfPhoto }, 'original', language), said = suggestionsFromFile({ comment, keywords });
    expect(said).toMatchObject({ dateOfPhoto, description: description.replace(/\n/g, '\n ') });
  });

test('a first line like a label of the other language belongs to the description', () => {
  for (const [language, description] of [['sk', 'Date: 1911'], ['en', 'Dátum: 1911'], ['sk', 'On the back: 1911'], ['en', 'Pôvodný komentár: 1911']]) {
    const { comment, keywords } = made({ description, dateOfPhoto: '1975' }, 'original', language);
    expect(suggestionsFromFile({ comment, keywords })).toMatchObject({ dateOfPhoto: '1975', description });
    expect(made({ description, dateOfPhoto: '1975', file: { comment, keywords } }, 'original', language).comment).toBe(comment);
  }
});

test('a Slovak download from before the English labels is read as it was', () => {
  const old = { comment: 'Dom.\nDate: 1950\nOriginal comment: stodola\nDátum: 1975\nPôvodný komentár: Eva\nOn the back: x', keywords: [APP] };
  expect(suggestionsFromFile(old)).toMatchObject({ dateOfPhoto: '1975', description: 'Dom.\nDate: 1950\nOriginal comment: stodola' });
  expect(inEnglish({ description: 'Nové.', file: old }).comment).toBe('Nové.\nDate: unknown\nOriginal comment: Eva\n On the back: x');
});

test('a tag that looks like a label is written as it is', () => {
  for (const language of LANGUAGES) for (const tag of ['Place: Vzorov', 'Miesto: Vzorov']) {
    const { keywords } = made({ tags: [tag] }, 'original', language);
    expect(keywords).toContain(tag);
    expect(keywordParts(keywords).place).toBe('Vzorov');
  }
});

test('uploaded again, an English download gives the same date', () => {
  for (const date of ['1989', ...months.flatMap(month => [`1989-${month}`, `1989-${month}-05`, `1989-${month}-28`])]) for (const unsure of [false, true]) {
    const { title, comment, keywords } = inEnglish({ description: 'Dom z roku 1901.', dateOfPhoto: date, unconfirmed: { date: unsure }, file: { back: '1960' } }), said = suggestionsFromFile({ title, comment, keywords });
    expect([said.dateOfPhoto, said.unconfirmed]).toEqual([date, unsure ? { date: true } : undefined]);
  }
});
