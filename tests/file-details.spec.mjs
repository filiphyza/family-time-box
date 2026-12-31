import { test, expect } from '@playwright/test';
import { ascii, loadSource, raw, tiff, windowsText } from './metadata-files.mjs';

const { parseCommentDate, parsePhotoCommentDate } = await loadSource('utils/photoCommentDates.ts');
const { composedByApp, detailsOfShownScan, keywordParts, namesNotOnPhoto, shownScanId, suggestionsFromFile, toFileDetails, withoutLabels } = await loadSource('utils/fileDetails.ts');

const { formatPartialDate, markUnconfirmed } = await loadSource('utils/partialDates.ts');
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
  ...['Eva (1990', 'Eva ( 1990 ) Ján', 'V roku 1990 sme boli na dvore', 'Na dvore 1990 s Evou', '1990 sme boli na dvore', 'začiatok 1990', 'Eva a Peter sa brali 1990']
    .map(comment => [comment, '1990', false, comment]),
  // Guesses with words in between, or after the date.
  ...['asi v roce 1975', 'asi niekedy v roku 1975', 'Asi: 1975', 'cca: 1975', '1975, asi?', '1975 - asi', 'Možno 1975', 'kolem roku 1975', 'zrejme 1975', 'pravdepodobne v roku 1975', 'snáď 1975', 'odhadom 1975', 'Odhad: 1975',
    'odhadnuté 1975', '1975 (odhad)', 'around 1975', 'about 1975', 'probably in 1975', 'c. 1975', '1975 zrejme'].map(comment => [comment, '1975', true, '']),
  ['Dvor (1975, asi)', '1975', true, 'Dvor'], ['asi na jar 1975', '1975', true, 'asi na jar'], ['asi Vianoce 1975', '1975', true, 'asi Vianoce'], ['asi v máji 1975', '1975-05', true, ''],
  ...['± 1975', '1975 ±', '1975 +-', 'C. 1975', 'cirka 1975', 'tuším 1975', 'myslím 1975', 'údajne 1975', 'possibly 1975', 'likely 1975', 'estimated 1975', 'est. 1975', '1975 podľa odhadu', '1975 [asi]',
    '1975 (neisté)', 'asi – 1975', 'cca, 1975', 'Tuším, že 1975', '1975 (približný dátum)'].map(comment => [comment, '1975', true, '']),
  ...['asi v júni', 'asi leto', 'probably June', 'about June'].map(guess => [`${guess}, 1975`, '1975', true, guess]), ['asi leto - 1975', '1975', true, 'asi leto'], ['asi leto, jeseň, 1975', '1975', true, 'asi leto, jeseň'], ['asi Eva, 1975', '1975', false, 'asi Eva'],
  ['1975 – asi, Vzorov', '1975', true, 'Vzorov'], ['1975, cca, Vzorov', '1975', true, 'Vzorov'], ['1975 asi v lete', '1975', false, 'asi v lete'], ['1975 ± 2 roky', '1975', true, '1975 ± 2 roky'],
  ['C. 1975 – babka', '1975', true, 'babka'], ['Babka\nC. 1975', '1975', true, 'Babka'], ['Umrel: 1975', '1975', true, 'Umrel: 1975'],
  ['Národ 1975', '1975', false, 'Národ'], ['Nároďák 1975', '1975', false, 'Nároďák'], ['Eva asi 2 roky 1975', '1975', false, 'Eva asi 2 roky'], ['Eva cca 3 roky 1975', '1975', false, 'Eva cca 3 roky'],
  // A limit is not the year; and texts that need theirs.
  ...['asi leto roku 1975', 'asi jeseň roku 1975', 'asi v máji roku 1975', 'asi začiatkom roku 1975', 'asi koniec 1975', 'asi pred rokom 1975', '1975 – odhad podľa účesu', 'Pred rokom 1975', 'pred 1975', 'po 1975', 'do roku 1975',
    'najneskôr 1975', 'before 1975', 'after 1975', 'until 1975', 'Od 1975 bývali vo Vzorove', 'Bývali tu do 1975', '1975 alebo skôr', '1970-te roky'].map(comment => [comment, /\d{4}/.exec(comment)[0], true, comment]),
  // The year of a birth or a death is seldom the photo's.
  ...['narodil sa 1975', 'umrel 1975', 'Narodil sa v roku 1975', 'Eva nar. 1975', 'Eva *1975', 'Stará mama (nar. 1901) s Evou', 'Ján, born 1932'].map(comment => [comment, /\d{4}/.exec(comment)[0], true, comment]),
  ['Na zahradě, nejspíš 1975', '1975', true, 'Na zahradě'], ['Narodeniny 1975', '1975', false, 'Narodeniny'], ['asi Vianoce alebo Silvester 1975', '1975', true, 'asi Vianoce alebo Silvester'], ['Asi v sobotu 5. 7. 1975', '1975-07-05', true, 'Asi v sobotu'],
  ['Grandma around the spring of 1951', '1951', true, 'Grandma around the spring of 1951'], ['Probably Easter 1963', '1963', true, 'Probably Easter'],
  // Whatever stands between the guess and the date, unless the guess is clearly about something else.
  ...['asi zač. leta', 'asi Veľ. noc', 'asi okt.', 'asi febr.', 'Asi v škôlke', 'asi malá Eva', 'Možno – ako vždy – u babky', 'asi v Dome kultúry, v lete'].map(guess => [`${guess} 1975`, '1975', true, guess]),
  ...['cca zač. r. 1975', 'asi konc. r. 1975', 'asi pol. r. 1975', 'asi v šk. r. 1975', 'asi 12.7 r. 1975', 'asi 12.7 rok 1975'].map(comment => [comment, '1975', true, comment]),
  ...['pribl. 1975', 'odh. 1975', 'odhadovaný rok 1975', 'približný dátum: 1975', 'neistý dátum 1975', 'podľa odhadu 1975', '1975 (dátum neistý)', '1975, dátum neistý', '1975 (nie je isté)', 'Myslím si, že 1975', '1975 neistá']
    .map(comment => [comment, '1975', true, '']),
  ['1975 (asi leto)', '1975', true, 'asi leto'], ['1975 (asi Eva)', '1975', false, 'asi Eva'], ['Eva, Peter, ?, 1975', '1975', true, 'Eva, Peter, ?'],
  ['Deti okolo, 1975', '1975', false, 'Deti okolo'], ['Prechádzka okolo, 1975', '1975', false, 'Prechádzka okolo'], ['Výlet okolo Tatier, 1975', '1975', false, 'Výlet okolo Tatier'], ['Stories about Eva, 1975', '1975', false, 'Stories about Eva'],
  ['Možno Eva na dvore, 1975', '1975', false, 'Možno Eva na dvore'], ['asi E. Vzorová, 1975', '1975', false, 'asi E. Vzorová'], ['asi 20 detí, 1975', '1975', false, 'asi 20 detí'],
  // The guess of an earlier sentence is about that one.
  ['Asi v lete. Vzorov 1975', '1975', false, 'Asi v lete. Vzorov'], ['Asi v škôlke. Rok 1975', '1975', false, 'Asi v škôlke.'], ['Asi v škôlke\nVzorov 1975', '1975', false, 'Asi v škôlke\nVzorov'], ['Asi u Dr. Vzora 1975', '1975', true, 'Asi u Dr. Vzora'], ['Okolo jazera. V roku 1975', '1975', false, 'Okolo jazera.'],
  // Feasts, holidays and days are time words.
  ...['okolo Veľkej noci', 'Eva, okolo Veľkej noci', 'okolo prázdnin', 'kolem prázdnin', 'asi Štedrý deň', 'asi Štedrý večer', 'asi Vianočné sviatky', 'asi Veľkonočný pondelok', 'asi Letné prázdniny', 'asi Sobota', 'okolo sviatkov',
    'okolo Mikuláša', 'okolo Dušičiek', 'okolo fašiangov', 'okolo sv. Mikuláša'].map(guess => [`${guess} 1975`, '1975', true, guess]),
  ...['asi Nový rok 1975', 'okolo Nového roku 1975', 'okolo polovice roku 1975'].map(comment => [comment, '1975', true, comment]),
  ['asi Prvý máj 1975', '1975-05', true, 'asi Prvý'], ['okolo soboty 12.7.1975', '1975-07-12', true, 'okolo soboty'], ['Okolo jazera 1975', '1975', false, 'Okolo jazera'], ['asi Eva 1975', '1975', false, 'asi Eva'],
  ['1975 (okolo jazera)', '1975', false, 'okolo jazera'], ['1975 (okolo domu)', '1975', false, 'okolo domu'], ['1975 (okolo Vianoc)', '1975', true, 'okolo Vianoc'],
  ...['okolo letných prázdnin', 'okolo Evinej svadby', 'okolo mojich narodenín', 'okolo Všetkých svätých', 'okolo Troch kráľov', 'okolo stredy', 'okolo víkendu', 'kolem svátků', 'kolem pololetí', 'kolem pátku', 'around the holidays', 'around my birthday',
    'around Thanksgiving', 'asi Deň matiek', 'asi Prvé sväté prijímanie', 'asi Svadba', 'asi Štědrý den', 'asi Neděle', 'možno Hody', 'podľa mňa', 'nie som si istá,', 'neviem presne,', 'plus mínus', 'viac-menej', 'give or take']
    .map(guess => [`${guess} 1975`, '1975', true, guess.replace(',', '')]),
  ...['okolo školského roka 1975', 'kolem půlky roku 1975', 'okolo Štedrého dňa 1975', 'asi 70-te roky 1975', '1975-ish'].map(comment => [comment, '1975', true, comment]),
  ...['1975 alebo tak', '1975 or so', '1975 plus mínus', '1975 tak nejak', '1975, presne neviem', '1975 – nie som si istá', '1975, ale nie som si istý', '1975, nevím přesně', '1975, neviem', '1975 (neviem presne)', '1975 tak približne', '1975 tak okolo',
    'roughly in 1975', '1975 roughly', '1975 či tak', 'Okolo. 1975'].map(comment => [comment, '1975', true, '']),
  ['okolo pondelka 14.7.1975', '1975-07-14', true, 'okolo pondelka'], ['asi 60-tych rokoch 1965', '1965', true, 'asi 60-tych rokoch'], ['okolo 70-tych rokov, 1975', '1975', true, 'okolo 70-tych rokov'], ['1975 (asi Sobota)', '1975', true, 'asi Sobota'],
  ...['okolo narodenia Evy', 'okolo neskorej jesene', 'okolo toho roku', 'okolo birmovky', 'okolo šk. r.', 'around that time'].map(guess => [`1975 (${guess})`, '1975', true, guess]),
  ...['okolo neskorej jesene', 'okolo minulého leta', 'okolo narodenia Evy', 'okolo birmovky', 'okolo tej doby', 'kolem té doby'].map(guess => [`${guess} 1975`, '1975', true, guess]),
  ...['okolo dedkovho pohrebu', 'okolo Petrovho pohrebu', 'okolo Evinho pohrebu', 'kolem naší svatby', 'kolem Eviny svatby', 'okolo Evinho leta'].map(guess => [`${guess} 1975`, '1975', true, guess]),
  ...['okolo šk. r. 1975', 'okolo pr. pol. 1975', 'okolo toho roku 1975'].map(comment => [comment, '1975', true, comment]), ['asi 60-ty rok 1960', '1960', true, 'asi 60-ty rok 1960'],
  // "okolo" of a place, unless a time follows, and ages.
  ['Okolo jazera dňa 12.7.1975', '1975-07-12', true, 'Okolo jazera dňa 12.7.1975'], ['Okolo domu večer 1975', '1975', true, 'Okolo domu večer'], ['Okolo jazera júl 1975', '1975-07', false, 'Okolo jazera'], ['Okolo jazera, rok 1975', '1975', false, 'Okolo jazera'], ['Okolo ul. Dlhej 1975', '1975', false, 'Okolo ul. Dlhej'],
  ['Všetci okolo. 1975', '1975', false, 'Všetci okolo.'], ['Deti okolo. Rok 1975', '1975', false, 'Deti okolo.'], ['1975 (okolo nás deti)', '1975', false, 'okolo nás deti'], ['1975, neviem kto to je', '1975', false, 'neviem kto to je'],
  ['asi 3 týždne stará Eva 1975', '1975', false, 'asi 3 týždne stará Eva'], ['Eva asi 3 mesiace 1975', '1975', false, 'Eva asi 3 mesiace'], ['Babka asi 70 rokov, 1975', '1975', false, 'Babka asi 70 rokov'],
  // Only a real abbreviation keeps a sentence open.
  ['S tetou Pr. 1975', '1975', false, 'S tetou Pr.'], ['Tu som ja. Rok 1975', '1975', false, 'Tu som ja.'],
  ['Otec, mama a ja. v roku 1975', '1975', false, 'Otec, mama a ja.'], ['Eva a Pr. 1975', '1975', false, 'Eva a Pr.'],
  ['asi 60-te roky, 1965', '1965', true, 'asi 60-te roky'], ['asi 70 roky 1975', '1975', true, 'asi 70 roky'], ['1975 tak asi', '1975', true, ''], ['1975, neviem presne', '1975', true, ''],
  // Labels go with the date.
  ['Dátum: 1975', '1975', false, ''], ['Rok: 1975', '1975', false, ''], ['Dátum: 1975, Miesto: Vzorov', '1975', false, 'Miesto: Vzorov'], ['❤️ 1975 Eva', '1975', false, '❤️ 1975 Eva'], ['Eva ❤️, 1975', '1975', false, 'Eva ❤️'],
]) test(`comment with a date: ${JSON.stringify(comment)}`, () => {
  expect(parseCommentDate(comment)).toEqual({ date, unsure, rest });
  expect(parsePhotoCommentDate(comment)).toBe(date);
});

for (const [comment, date, unsure, rest] of [
  ['Eva a Ján 1975', '1975', false, 'Eva a Ján'], ['Jan 1975', '1975-01', true, ''], ['12. jan 1975', '1975-01-12', false, ''], ['Vzorov 1234, 1975', '1975', false, 'Vzorov 1234'], ['Dom č. 1234 – 1975', '1975', false, 'Dom č. 1234'],
  ['Eva Č. 1975', '1975', false, 'Eva Č.'], ['Fotil Č. 1975', '1975', false, 'Fotil Č.'], ['Fotograf Č. 1975', '1975', false, 'Fotograf Č.'], ['Svadba Obrová Č. 1975', '1975', false, 'Svadba Obrová Č.'], ['Rodina Č. 1975', '1975', false, 'Rodina Č.'], ['Foto 1234-5678, 1975', '1975', false, 'Foto 1234-5678'], ['Skupina 1234/5678 v lete 1975', '1975', false, 'Skupina 1234/5678 v lete'],
  ['1975 m. Eva', '1975', false, 'm. Eva'], ['Vzorov 1975 m.', '1975', false, 'Vzorov 1975 m.'],
  ['c.1975', '1975', true, ''], ['+-1975', '1975', true, ''], ['+/-1975', '1975', true, ''],
  ['Možno Ján, 1975', '1975', false, 'Možno Ján'], ['Kriváň 1975 m.', '1975', false, 'Kriváň 1975 m.'], ['ASI V LETE 1975', '1975', true, 'ASI V LETE'],
  ['Dvor, cca r.1975', '1975', true, 'Dvor'], ['ca.1975', '1975', true, ''],
  ['Kriváň (2494 m), júl 1975', '1975-07', false, 'Kriváň (2494 m)'], ['Dvor 2000', '2000', false, 'Dvor'], ['Eva C. 1975', '1975', false, 'Eva C.'], ['Vzorov 1826', '1826', false, 'Vzorov'],
  ...['Vzorov 1234', 'Škoda 1203', '2494 m', 'Na Kriváni (2494 m)', 'tel. 0905 123 456', 'Dom č. 1234, Vzorov', 'Vzorov č. 1234', 'Dom č. 1975', 'Dom číslo 1975', 'auto za 2000 Kčs', 'zľava 1980 Sk', '1900 kg zemiakov', 'Vzorov 1825', 'Vzorov 2001', 'DOM Č. 1975', 'Foto Č. 1950', 'Č. 1950 – Eva', 'Album Č. 12/1975', 'Fotka Č. 1950', 'Fotografia Č. 1950', 'Obr. Č. 1950', 'Obraz Č. 1950', 'Snímka Č. 1950', 'Obrázok Č. 1950', 'Negatív Č. 1950', 'Chata Č. 1950', 'Dom Č. 1950', 'Kriváň (1975 m.)', 'Dom ČÍS. 1975', 'Chata 1975 m n. m.', 'Chata 1975 m.n.m.', 'Eva 1700 – 1975'].map(comment => [comment]),
]) test(`what can be the year of a photo in 2000: ${comment}`, () => {
  expect(parseCommentDate(comment, 2000)).toEqual(date && { date, unsure, rest });
});

test('ordinary captions with a plain date are sure', () => {
  const subjects = ['Na dvore', 'Eva a Ján', 'Svadba vo Vzorove', 'Pred domom', 'Po obede', 'Okolo jazera', 'Eva (3 roky)', 'Dom na konci dediny', 'Rodina Vzorová, Lúka', 'Starká s kozou', 'Možno Eva', 'Dovolenka pri mori', 'At the lake'];
  const dates = { '1975': '1975', 'júl 1975': '1975-07', '7/1975': '1975-07', '12. 7. 1975': '1975-07-12', '12. júla 1975': '1975-07-12', '1975-07-12': '1975-07-12', 'v roku 1975': '1975' };
  for (const subject of subjects) for (const [written, date] of Object.entries(dates)) for (const separator of [', ', ' – ', ' - ', '\n', '. ', ' ']) for (const comment of [subject + separator + written, written + separator + subject]) {
    const found = parseCommentDate(comment), rest = found?.rest.replace(/\.$/, '');
    expect({ comment, ...found, rest }).toEqual({ comment, date, unsure: false, rest: separator === ' ' && rest === comment ? comment : subject });
  }
});

test('a comment without a clear date gives none, and long ones take no time', () => {
  for (const comment of ['', 'Na dvore', 'cca 1968–1970', '1968 alebo 1969']) expect(parseCommentDate(comment)).toBeUndefined();
  const start = Date.now();
  for (const filling of [' ', '\0', '-', '(', '1990 ', 'asi ', 'ASI ', 'v ', '1', '?', '.', 'asi 1990, ', '± ', 'C. ', 'asi, ', 'asi. A ', '1234-', 'okolo. ', 'Deti okolo Evinej ', 'nie som si ista ']) for (const [first, last] of [['1990', '1990'], ['asi C', 'C. 1990']]) {
    parseCommentDate(first + filling.repeat(65_000 / filling.length) + last);
  }
  parseCommentDate(' '.repeat(10_000_000));
  expect(Date.now() - start).toBeLessThan(3000); // about 0.4 s on its own
});

test('keywords: known ones by any case, accents and spaces, the others as they are', () => {
  expect(keywordParts(['MIESTO :Vymyslená  Lúka', 'osoba: Eva Vzorová?', 'Osoba:Ján Vzor', 'OSOBA: eva vzorová', 'Seria: Žatva: deň 1', 'Povodny  sken : img100', 'family time box foto: abc-1',
    'Datum odhadnuty', 'format: 13x9cm', 'voz', 'Zdroj: album', 'Formát: neznámy'])).toEqual({
    place: 'Vymyslená  Lúka', people: ['Eva Vzorová?', 'Ján Vzor'], series: 'Žatva: deň 1', originalScan: 'img100', photoId: 'abc-1', estimated: true, printSize: '9 × 13 cm',
    other: ['voz', 'Zdroj: album', 'Formát: neznámy'],
  });
  expect(keywordParts()).toEqual({ people: [], estimated: false, other: [] });
  expect(keywordParts(['Miesto: ', 'Osoba: ?'])).toEqual({ people: [], estimated: false, other: [] });
});

for (const [value, size] of [['9x13 cm (podľa skenu)', '9 × 13 cm'], ['8,5x12,5 cm', '8,5 × 12,5 cm'], ['12.5 × 8.5', '8,5 × 12,5 cm'], ['9 cm x 13 cm', '9 × 13 cm'], ['85x125 mm', '8,5 × 12,5 cm'],
  ['4x6 in', undefined], ['4x6"', undefined], ['201x13 cm', undefined], ['1063x1535', undefined], ['900x1300 mm', '90 × 130 cm'], ['1063x1535 px', undefined], ['0x13 cm', undefined]]) test(`print size in a keyword: ${value}`, () => {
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

test('"(?)" makes a place and a name unsure, too', () => {
  expect(suggested({ keywords: ['Miesto: Vzorov (?)'] })).toMatchObject({ location: 'Vzorov', unconfirmed: { location: true } });
  expect(keywordParts(['Osoba: Eva Vzorová (?)', 'Osoba: Ján Vzor ?', 'Osoba: (?)']).people).toEqual(['Eva Vzorová?', 'Ján Vzor?']);
  expect(keywordParts(['Osoba: Eva Vzorová', 'Osoba: eva vzorová?', 'Osoba: Ján Vzor? (1920)', 'Osoba: Oto Vzor (1920 – ?)']).people).toEqual(['Eva Vzorová?', 'Ján Vzor (1920)?', 'Oto Vzor (1920 – ?)']);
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
  ...['OLYMPUS DIGITAL CAMERA', 'SONY DSC', 'Epson Perfection 2020', 'HP Scanjet 2400', 'CanoScan 9000F 2010', 'CREATOR: gd-jpeg v1.0 (using IJG JPEG v62), quality = 90\n'].map(text => [`nothing for ${text.slice(0, 16)}`, { title: text, comment: text }, '']),
]) test(`description from the file: ${name}`, () => {
  expect(suggested(texts).description).toBe(description);
  expect(suggested(texts).aiMetadata?.description).toEqual(description ? fromFile(description) : undefined);
  expect(details(texts)).toMatchObject(texts);
});

test('a word that only starts like a scanner is a description', () => {
  expect(suggested({ comment: 'Epsonova chata 1975' })).toStrictEqual({ dateOfPhoto: '1975', description: 'Epsonova chata', aiMetadata: { description: fromFile('Epsonova chata') } });
});

test('a year in a scanner\'s own text is not the photo\'s', () => {
  expect(suggested({ comment: 'Epson Perfection 2020' })).toStrictEqual({ dateOfPhoto: '', description: '' });
});

for (const [text, date, unsure, description] of [
  ['Scanner software 2026', '', false, 'Scanner software 2026'], ['cca 1990 Na dvore', '', false, 'cca 1990 Na dvore'], ['Epson Perfection 2020', '', false, ''],
  ['12.7.1968', '1968-07-12', false, ''], ['jun 1994', '1994-06', false, ''], ['cca 1990', '1990', true, ''], ['(1990?)', '1990', true, ''], ['v roku 1990', '1990', false, ''], ['rok 1990', '1990', false, ''], ['okolo roku 1990', '1990', true, ''],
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

// Windows writes the title of a TIFF into the image description as well.
for (const [what, texts, expected] of [
  ['alone', {}, { dateOfPhoto: '1975', description: '', unconfirmed: { date: true } }],
  ['before the date of a camera', { exif: { 0x9003: ascii('2001:05:06 07:08:09') } }, { dateOfPhoto: '1975', description: '', unconfirmed: { date: true } }],
  ['with a comment that has none', { comment: 'Na dvore' }, { dateOfPhoto: '1975', description: 'Na dvore', unconfirmed: { date: true }, aiMetadata: { description: fromFile('Na dvore') } }],
  ['after the date of the comment', { comment: '1968' }, { dateOfPhoto: '1968', description: '' }],
  ['not when there is more in it', { title: 'Žatva 1975' }, { dateOfPhoto: '', description: 'Žatva 1975', aiMetadata: { description: fromFile('Žatva 1975') } }],
]) test(`a title that is only a date gives an unsure date: ${what}`, () => {
  const { title = '1975', comment, exif } = texts, main = { 0x010e: raw(Buffer.from(`${title}\0`), 2), 0x9c9b: windowsText(title), ...(comment ? { 0x9c9c: windowsText(comment) } : {}) };
  expect(suggestionsFromFile(toFileDetails(readFileMetadata(tiff({ main, exif })), 'scan-1.tif'))).toStrictEqual(expected);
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
  expect(namesNotOnPhoto({ people: ['eva  vzorová', 'Peter Vzor (1920)'], faceTags: [{ id: 't', name: 'Mária Vzorová', x: 1, y: 1 }] }, file)).toEqual(['Ján Vzor?']);
  expect(namesNotOnPhoto({ people: ['Ján Vzor'] }, details({ keywords: ['Osoba: Ján Vzor?'] }))).toEqual([]);
});

// --- Labels in Slovak and English.

for (const [slovak, english] of [
  ['Miesto: Vzorov?', 'Place: Vzorov?'], ['Osoba: Eva Vzorová (?)', 'Person: Eva Vzorová (?)'], ['Séria: Žatva: deň 1', 'Series: Žatva: deň 1'], ['Formát: 9x13 cm', 'Print size: 9x13 cm'],
  ['Formát: 9x13 cm (podľa skenu)', 'Print size: 9x13 cm (from the scan)'], ['pôvodný sken: img100', 'original scan: img100'], ['dátum odhadnutý', 'date estimated'], ['Family Time Box foto: abc-1', 'Family Time Box photo: abc-1'],
]) test(`a keyword means the same in both languages: ${english}`, () => {
  const { other, ...parts } = keywordParts([english]);
  expect(other).toEqual([]);
  expect({ ...parts, other }).toEqual(keywordParts([slovak]));
  expect(keywordParts([english.toUpperCase().replace(':', ' :')]).other).toEqual([]);
  expect(keywordParts([slovak, english])).toEqual(keywordParts([slovak]));
});

test('keywords in two languages name one place and one person', () => {
  expect(keywordParts(['Miesto: Praha', 'place: praha?', 'Osoba: Eva', 'Person: Eva', 'Person: Ján'])).toEqual({ place: 'praha?', people: ['Eva', 'Ján'], estimated: false, other: [] });
  expect(keywordParts(['Miesto: Praha', 'Place: Brno']).place).toBeUndefined();
});

test('keywords of other programs that resemble the labels stay as they are', () => {
  const other = ['Date: 1999', 'Dátum: 1999', 'Format: JPEG', 'Print size: large', 'date estimated: yes', 'Original comment: x', 'unknown', 'Place', 'Family Time Box photo'];
  expect(keywordParts(other)).toEqual({ people: [], estimated: false, other });
  expect(keywordParts(['Format: 9x13 cm']).printSize).toBe('9 × 13 cm');
});

const KEYWORD = { sk: 'Family Time Box foto: p1', en: 'Family Time Box photo: p1' };
for (const [language, keyword] of Object.entries(KEYWORD)) test(`a comment with English labels and the ${language} keyword is the app's own`, () => {
  const said = (comment, more = []) => { const { dateOfPhoto, description, unconfirmed } = suggested({ comment, keywords: [keyword, ...more] }); return [dateOfPhoto, description, unconfirmed]; };
  expect(said('Dom z roku 1901.\nDate: July 15, 1989')).toEqual(['1989-07-15', 'Dom z roku 1901.', undefined]);
  expect(said('Dom z roku 1901.\r\nDate: July 1989 (?)\r\nOn the back: 1950')).toEqual(['1989-07', 'Dom z roku 1901.', { date: true }]);
  expect(said('Dom z roku 1901.\nDate: 1989\nOriginal comment: 1950', ['date estimated'])).toEqual(['1989', 'Dom z roku 1901.', { date: true }]);
  expect(said('Dom z roku 1901.\nDate: unknown\nOn the back: 1950')).toEqual(['', 'Dom z roku 1901.', undefined]);
  expect(said('Dom z roku 1901.\nComment (added by Claude): 1950')).toEqual(['', 'Dom z roku 1901.', undefined]);
  // One line of each language.
  expect(said('Dom z roku 1901.\nDátum: 1989\nOn the back: 1950')).toEqual(['1989', 'Dom z roku 1901.', undefined]);
  expect(said('Dom z roku 1901.\nDate: 1989\nNa rube: 1950')).toEqual(['1989', 'Dom z roku 1901.', undefined]);
});

test('which files the app has written', () => {
  for (const line of ['Dátum: 1989', 'Date: 1989', 'Na rube: x', 'On the back: x', 'Pôvodný komentár: x', 'Original comment: x', 'Komentár (doplnil Claude): x', 'Comment (added by Claude): x']) for (const keyword of Object.values(KEYWORD)) {
    const file = { comment: `Dom.\n${line}`, keywords: [keyword] };
    expect(composedByApp(file)).toBe(true);
    for (const other of [{ ...file, keywords: ['voz'] }, { ...file, keywords: undefined }, { ...file, byClaude: true }, { ...file, comment: `Dom, ${line}` }]) expect(composedByApp(other)).toBe(false);
    expect(withoutLabels(`${line}\n${line}`)).toBe(`${line}\n ${line}`);
  }
  // Another program's comment is read as before.
  expect(suggested({ comment: 'Dom z roku 1901.\nDate: 1989' }).dateOfPhoto).toBe('');
  expect(suggested({ comment: 'Na dvore\nDate: 1989' })).toMatchObject({ dateOfPhoto: '1989', description: 'Na dvore' });
});

for (const language of ['sk', 'en']) test(`every date that a download writes is read back: ${language}`, () => {
  const months = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0'));
  for (const date of ['1900', '1989', ...months.flatMap(month => [`1989-${month}`, `1989-${month}-01`, `1989-${month}-12`, `1989-${month}-28`])]) for (const unsure of [false, true]) {
    const written = markUnconfirmed(formatPartialDate(date, language), unsure);
    expect({ written, ...parseCommentDate(written) }).toEqual({ written, date, unsure, rest: '' });
  }
});
