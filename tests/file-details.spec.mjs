import { test, expect } from '@playwright/test';
import { ascii, loadSource, tiff, windowsText } from './metadata-files.mjs';

const { parseCommentDate, parsePhotoCommentDate } = await loadSource('utils/photoCommentDates.ts');
const { detailsOfShownScan, keywordParts, namesNotOnPhoto, shownScanId, suggestionsFromFile, toFileDetails } = await loadSource('utils/fileDetails.ts');

const { readFileMetadata } = await loadSource('utils/fileMetadata.ts');

const details = (metadata = {}) => toFileDetails({ keywords: [], ...metadata }, 'scan-1.tif');
const suggested = metadata => suggestionsFromFile(details(metadata));
const fromFile = value => ({ value, sourcePhotoIds: [], suggestedBy: 'file' });

for (const [comment, date, unsure, rest] of [
  ['1990', '1990', false, ''], ['v roku 1990', '1990', false, ''], ['cca 1990', '1990', true, ''], ['1968-07-23 (23.7.1968)', '1968-07-23', false, ''],
  ['cca 1990 – Na dvore', '1990', true, 'Na dvore'], ['ca. 1990 Na dvore', '1990', true, 'Na dvore'], ['Okolo roku 1990: Na dvore', '1990', true, 'Na dvore'],
  ['~1990, Na dvore', '1990', true, 'Na dvore'], ['asi jún 1990 – Na dvore', '1990-06', true, 'Na dvore'], ['1990? Na dvore', '1990', true, 'Na dvore'],
  ['Na dvore, asi v roku 1990', '1990', true, 'Na dvore'], ['Na dvore (asi 1990)', '1990', true, 'Na dvore'], ['Na dvore 1990 (?)', '1990', true, 'Na dvore'],
  ['Na dvore (1990)?', '1990', true, 'Na dvore'], ['Na dvore, 1990 asi', '1990', true, 'Na dvore'], ['Asi v lete 1990', '1990', true, 'Asi v lete'],
  // The guess is about something else.
  ['asi Eva 1990', '1990', false, 'asi Eva'], ['1990 asi na dvore', '1990', false, 'asi na dvore'], ['1990, asi Eva', '1990', false, 'asi Eva'], ['Kto je to? 1990', '1990', false, 'Kto je to?'],
  // Nothing loose is left.
  ['Na dvore, 1990', '1990', false, 'Na dvore'], ['Na dvore – 1990.', '1990', false, 'Na dvore'], ['Na dvore, 1990, Eva', '1990', false, 'Na dvore, Eva'],
  ['Na dvore (1990) s Evou', '1990', false, 'Na dvore s Evou'], ['Na dvore (1990), Eva', '1990', false, 'Na dvore, Eva'], ['(1990) Na dvore', '1990', false, 'Na dvore'],
  ['Eva (Vzorov, 1990)', '1990', false, 'Eva (Vzorov)'], ['1990 (Vzorov)', '1990', false, 'Vzorov'], ['Na dvore. 1990. Eva spí.', '1990', false, 'Na dvore. Eva spí.'],
  ['Na dvore\n1990\nEva', '1990', false, 'Na dvore\nEva'], ['jún 1994 škôlka Vzorov', '1994-06', false, 'škôlka Vzorov'], ['Čučoriedky 12. júna 1990', '1990-06-12', false, 'Čučoriedky'],
  ['1990 – ?', '1990', true, ''], ['1968, júl 1968: Žatva', '1968-07', false, 'Žatva'], ['1990 – Na dvore'.normalize('NFD'), '1990', false, 'Na dvore'],
  // Without the date these would be broken.
  ...['Eva (1990', 'Eva ( 1990 ) Ján', 'V roku 1990 sme boli na dvore', 'Na dvore 1990 s Evou', 'Eva nar. 1990', 'Eva *1990', 'Od 1990 bývali vo Vzorove', '1990 sme boli na dvore', 'Bývali tu do 1990', '1990-te roky', 'Narodil sa v roku 1990']
    .map(comment => [comment, '1990', false, comment]),
]) test(`comment with a date: ${JSON.stringify(comment)}`, () => {
  expect(parseCommentDate(comment)).toEqual({ date, unsure, rest });
  expect(parsePhotoCommentDate(comment)).toBe(date);
});

test('a comment without a clear date gives none, and long ones take no time', () => {
  for (const comment of ['', 'Na dvore', 'cca 1968–1970', '1968 alebo 1969']) expect(parseCommentDate(comment)).toBeUndefined();
  const start = Date.now();
  for (const filling of [' ', '-', '(', '1990 ', 'asi ']) parseCommentDate(`1990${filling.repeat(32_000 / filling.length)}1990`);
  expect(Date.now() - start).toBeLessThan(3000);
});

test('keywords: known ones by any case, accents and spaces, the others as they are', () => {
  expect(keywordParts(['MIESTO :Vymyslená  Lúka', 'osoba: Eva Vzorová?', 'Osoba:Ján Vzor', 'OSOBA: eva vzorová', 'Seria: Žatva: deň 1', 'Povodny  sken : img100', 'family time box foto: abc-1',
    'Datum odhadnuty', 'format: 13x9cm', 'voz', 'Zdroj: album', 'Formát: neznámy'])).toEqual({
    place: 'Vymyslená  Lúka', people: ['Eva Vzorová', 'Ján Vzor'], series: 'Žatva: deň 1', originalScan: 'img100', photoId: 'abc-1', estimated: true, printSize: '9 × 13 cm',
    other: ['voz', 'Zdroj: album', 'Formát: neznámy'],
  });
  expect(keywordParts()).toEqual({ people: [], estimated: false, other: [] });
  expect(keywordParts(['Miesto: ', 'Osoba: ?'])).toEqual({ people: [], estimated: false, other: [] });
});

for (const [value, size] of [['9x13 cm (podľa skenu)', '9 × 13 cm'], ['8,5x12,5 cm', '8,5 × 12,5 cm'], ['12.5 × 8.5', '8,5 × 12,5 cm'], ['9 cm x 13 cm', '9 × 13 cm'], ['85x125 mm', '8,5 × 12,5 cm'],
  ['4x6 in', '10 × 15 cm'], ['1063x1535 px', undefined], ['0x13 cm', undefined]]) test(`print size in a keyword: ${value}`, () => {
  expect(keywordParts([`Formát: ${value}`]).printSize).toBe(size);
});

test('details keep the file\'s texts and leave empty fields out', () => {
  const texts = { title: 'Žatva', comment: 'Žatva', subject: 'Námet', author: 'Eva Vzorová', keywords: ['voz', 'pôvodný sken: img100', 'Formát: 9x13 cm', 'Miesto: Vzorov'],
    taken: '2001-05-06T07:08:09', camera: { make: 'Vymyslená' }, gps: { latitude: 1, longitude: 2 } };
  expect(details({ ...texts, software: 'Skener 2; Metadata by Claude', pixels: { width: 3000, height: 3000 }, dpi: { x: 300, y: 300 } }))
    .toStrictEqual({ fileName: 'scan-1.tif', ...texts, originalScan: 'img100', printSize: '9 × 13 cm', byClaude: true });
  expect(details({ software: 'Skener 2' })).toStrictEqual({ fileName: 'scan-1.tif' });
});

test('a print size is calculated only from a believable resolution', () => {
  const pixels = { width: 1535, height: 1063 };
  expect(details({ pixels, dpi: { x: 300, y: 300 } })).toStrictEqual({ fileName: 'scan-1.tif', printSize: '9 × 13 cm', printSizeCalculated: true });
  for (const metadata of [{ pixels, dpi: { x: 96, y: 96 } }, { pixels }, { pixels: { width: 20, height: 20 }, dpi: { x: 300, y: 300 } }]) expect(details(metadata)).toStrictEqual({ fileName: 'scan-1.tif' });
});

test('the date in the comment is the photo\'s, and may be unsure', () => {
  expect(suggested({ comment: '1990' })).toStrictEqual({ dateOfPhoto: '1990', description: '' });
  expect(suggested({ comment: 'cca 1990', taken: '2001-05-06T07:08:09' })).toStrictEqual({ dateOfPhoto: '1990', description: '', unconfirmed: { date: true } });
  expect(suggested({ comment: '1990', keywords: ['dátum odhadnutý'] })).toStrictEqual({ dateOfPhoto: '1990', description: '', unconfirmed: { date: true } });
  expect(suggested({ keywords: ['dátum odhadnutý'] })).toStrictEqual({ dateOfPhoto: '', description: '' });
});

test('the camera\'s date is a suggestion, when the comment has none', () => {
  expect(suggested({ comment: 'Na dvore', taken: '2001-05-06T07:08:09' })).toStrictEqual({
    dateOfPhoto: '2001-05-06', description: 'Na dvore', aiMetadata: { dateOfPhoto: fromFile('2001-05-06'), description: fromFile('Na dvore') },
  });
});

test('one place is suggested, two are not, and "?" makes it unsure', () => {
  expect(suggested({ keywords: ['Miesto: Vzorov'] })).toStrictEqual({ dateOfPhoto: '', description: '', location: 'Vzorov', aiMetadata: { location: fromFile('Vzorov') } });
  expect(suggested({ comment: '1990?', keywords: ['Miesto: Vzorov ?', 'miesto: vzorov'] })).toStrictEqual({
    dateOfPhoto: '1990', description: '', location: 'Vzorov', aiMetadata: { location: fromFile('Vzorov') }, unconfirmed: { date: true, location: true },
  });
  expect(suggested({ keywords: ['Miesto: Vzorov', 'Miesto: Lúka'] })).toStrictEqual({ dateOfPhoto: '', description: '' });
});

for (const [name, texts, description] of [
  ['the title before the comment', { title: 'Žatva', comment: '1990 – Na dvore' }, 'Žatva'], ['the title that the comment repeats', { title: 'Žatva 1990', comment: 'Žatva 1990' }, 'Žatva 1990'],
  ['the comment without its date', { comment: '1990 – Na dvore' }, 'Na dvore'], ['the comment when the title is only a date', { title: '1990', comment: '1990 – Na dvore' }, 'Na dvore'],
  ['the comment when a camera wrote the title', { title: 'SONY DSC', comment: 'Na dvore' }, 'Na dvore'],
  ...['OLYMPUS DIGITAL CAMERA', 'SONY DSC', 'Epson Perfection 2020', 'CREATOR: gd-jpeg v1.0 (using IJG JPEG v62), quality = 90\n'].map(text => [`nothing for ${text.slice(0, 16)}`, { title: text, comment: text }, '']),
]) test(`description from the file: ${name}`, () => {
  expect(suggested(texts).description).toBe(description);
  expect(suggested(texts).aiMetadata?.description).toEqual(description ? fromFile(description) : undefined);
  expect(details(texts)).toMatchObject(texts);
});

test('a year in a scanner\'s own text is not the photo\'s', () => {
  expect(suggested({ comment: 'Epson Perfection 2020' })).toStrictEqual({ dateOfPhoto: '', description: '' });
});

for (const [text, date, unsure, description] of [
  ['Scanner software 2026', '', false, 'Scanner software 2026'], ['cca 1990 Na dvore', '', false, 'cca 1990 Na dvore'], ['Epson Perfection 2020', '', false, ''],
  ['12.7.1968', '1968-07-12', false, ''], ['jun 1994', '1994-06', false, ''], ['cca 1990', '1990', true, ''], ['(1990?)', '1990', true, ''],
]) test(`image description, where scanners write, too: ${text}`, () => {
  const file = toFileDetails(readFileMetadata(tiff({ main: { 0x010e: ascii(text) } })), 'scan-1.tif');
  expect(file).toStrictEqual({ fileName: 'scan-1.tif', comment: text, commentSource: 'ImageDescription' });
  expect(suggestionsFromFile(file)).toStrictEqual({ dateOfPhoto: date, description,
    ...(unsure ? { unconfirmed: { date: true } } : {}), ...(description ? { aiMetadata: { description: fromFile(description) } } : {}) });
});

test('the same text as a Windows comment is somebody\'s own', () => {
  const file = toFileDetails(readFileMetadata(tiff({ main: { 0x9c9c: windowsText('Scanner software 2026'), 0x010e: ascii('Skener') } })), 'scan-1.tif');
  expect(file).toStrictEqual({ fileName: 'scan-1.tif', comment: 'Scanner software 2026' });
  expect(suggestionsFromFile(file)).toStrictEqual({ dateOfPhoto: '2026', description: 'Scanner software', aiMetadata: { description: fromFile('Scanner software') } });
});

test('an image description without a clear date leaves the date to the camera', () => {
  expect(suggested({ comment: 'Model 2026', commentSource: 'ImageDescription', taken: '2001-05-06T07:08:09' })).toMatchObject({ dateOfPhoto: '2001-05-06', aiMetadata: { dateOfPhoto: fromFile('2001-05-06') } });
});

test('details belong to the scan that is shown', () => {
  const [first, second] = [{ fileName: 'a.tif' }, { fileName: 'b.tif' }], photo = { id: 'p1', fileDetails: { 'p1-legacy-v1': first, r2: second } };
  expect(shownScanId(photo)).toBe('p1-legacy-v1');
  expect(detailsOfShownScan(photo)).toBe(first);
  expect(detailsOfShownScan({ ...photo, originalRevision: 'legacy-v1' })).toBe(first);
  expect(detailsOfShownScan({ ...photo, originalRevision: 'r2' })).toBe(second);
  expect(detailsOfShownScan({ id: 'p1' })).toBeUndefined();
});

test('names of the file that are not on the photo', () => {
  const file = details({ keywords: ['Osoba: Eva Vzorová', 'Osoba: Ján Vzor?', 'Osoba: Peter Vzor', 'Osoba: Mária Vzorová'] });
  expect(namesNotOnPhoto({ people: ['eva  vzorová', 'Peter Vzor (1920)'], faceTags: [{ id: 't', name: 'Mária Vzorová', x: 1, y: 1 }] }, file)).toEqual(['Ján Vzor']);
});
