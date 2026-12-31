import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ascii, jpeg, loadSource, long, rational, raw, short, tiff, windowsText, xmp, xmpList } from './metadata-files.mjs';
import { readParts, run } from '../scripts/move-file-details.mjs';

const { diskPath, markOf, planMove, unaccounted } = await loadSource('utils/fileDetailsMove.ts');
const { readFileMetadata } = await loadSource('utils/fileMetadata.ts');

// Everything here is invented.
const FILE = 'Vzorový archív\\1975\\1975_na-dvore_img12.tif', MOVED = 'Vzorový archív\\1976\\1976_na-dvore_img12-2.tif';
const META = 'Metadáta zo súboru (doplnil Claude 1. 2. 2026):', CONTEXT = 'Kontext z archívu (doplnil Claude, 1. 2. 2026):', NEW = 'Nové umiestnenie súboru (doplnil Claude 3. 2. 2026):';
const fromFile = {
  fileName: '1975_na-dvore_img12.tif', originalScan: 'img12', printSize: '9 × 13 cm', title: 'Na dvore', comment: 'cca 1975 – Na dvore',
  keywords: ['dátum odhadnutý', 'Miesto: Vzorov', 'Osoba: Ján Vzor', 'Formát: 9x13 cm', 'pôvodný sken: img12'],
};
const LINES = [
  `Súbor na disku: ${FILE}`, 'Komentár zo súboru: žiadny (krátky popis doplnil Claude: „cca 1975 – Na dvore“)', 'Názov: Na dvore', 'Dátum: cca 1975', 'Miesto: Vzorov', 'Formát: 9x13 cm',
  'Osoby / mená: nemenované', 'Text na rube: rub nebol skenovaný', 'Kľúčové slová: dátum odhadnutý; Miesto: Vzorov; Formát: 9x13 cm; pôvodný sken: img12',
];
const block = (lines, heading = META) => [heading, ...lines.map(line => `– ${line}`)].join('\n'), oneLine = lines => [META, ...lines].join(' – ');
/** The plan, after what has to be true of every one. */
const plan = (notes, file = fromFile, stored) => {
  const result = planMove(notes, file, stored);
  expect(unaccounted(notes, result)).toEqual([]);
  for (const [field, value] of Object.entries(stored ?? {})) expect(result.details[field]).toEqual(value);
  const again = planMove(result.notes, file, result.details);
  expect([again.notes, again.details, again.removed]).toEqual([result.notes, result.details, []]);
  return result;
};
const left = (...lines) => plan(block(lines)).notes;

for (const [name, notes] of [['one line', oneLine(LINES)], ['many lines', block(LINES)]]) test(`a block of ${name} goes when the details have all of it`, () => {
  const { notes: after, details, removed, kept } = plan(notes);
  expect(after).toBe('');
  expect(details).toEqual({ ...fromFile, path: FILE, byClaude: true });
  expect(kept).toEqual([]);
  expect(removed).toHaveLength(LINES.length + 1); // and the heading
  expect(removed.filter(({ why }) => why === 'says nothing').map(({ line }) => line.replace('– ', ''))).toEqual([LINES[6], LINES[7], META]);
});

test('a line that says more than the file stays under its heading', () => {
  for (const line of ['Dátum: cca 1975 – odhad podľa účesu', 'Dátum: 1975', 'Dátum: cca 1976', 'Dátum: pred 1975', 'Miesto: Iný Vzorov', 'Miesto: Vzorov?', 'Miesto: Vzorov – podľa babky', 'Názov: Na dvore u babky', 'Formát: 10x15 cm', 'Formát: malá (pod 9x13 cm)',
    'Osoby: Ján Vzor vľavo', 'Osoby: Ján Vzor, Eva Vzorová', 'Osoby: nemenované, asi susedia', 'Komentár zo súboru: „Na dvore“', 'Komentár zo súboru: žiadny (krátky popis doplnil Claude: „Pri dome“)', 'Kľúčové slová: Formát: 9x13 cm; Vianoce', 'Popis: Dvaja na dvore.', 'Babka povedala, že je to u susedov.', 'Rub: neskenovaný'])
    for (const notes of [block(['Miesto: neuvedené', line, 'Názov: Na dvore']), ...(/^(Popis|Babka)/.test(line) ? [] : [oneLine(['Miesto: neuvedené', line, 'Názov: Na dvore'])])]) {
      const { notes: after, kept, removed, details } = plan(notes);
      expect(after).toBe(notes.includes('\n') ? block([line]) : oneLine([line]));
      expect(kept.map(text => text.replace(/^– /, ''))).toEqual([line]);
      expect(removed).toHaveLength(2);
      expect(details.back).toBeUndefined();
    }
});
test('dates, sizes, names and places count as the same only with the same meaning', () => {
  expect(left('Dátum: asi 1975', 'Dátum: cca 1975 – odhad', 'Formát: 13 × 9 cm', 'Osoby: Ján Vzor')).toBe('');
  expect(planMove(block(['Osoby: Ján Vzor, Eva Vzorová']), { ...fromFile, keywords: ['Osoba: Eva Vzorová', 'Osoba: Ján Vzor'] }).notes).toBe('');
  expect(planMove(block(['Dátum: 1975']), { ...fromFile, comment: '1975', keywords: [] }).notes).toBe('');
  expect(planMove(block(['Dátum: 1975']), { ...fromFile, comment: '1975' }).notes).toBe(block(['Dátum: 1975'])); // a keyword calls it estimated
});
test('a comment quoted as the family’s is not marked as Claude’s', () => {
  const file = { ...fromFile, comment: 'U babky', byClaude: true };
  expect(plan(block(['Komentár zo súboru: „U babky“']), file)).toMatchObject({ notes: '', details: { comment: 'U babky' } });
  expect(plan(block(['Komentár zo súboru: „U babky“']), file).details.byClaude).toBeUndefined();
  expect(plan(block(['Komentár zo súboru: „U dedka“']), file).details.byClaude).toBe(true);
  expect(plan(block(['Komentár zo súboru: žiadny']), file)).toMatchObject({ notes: '', details: { byClaude: true } });
  // Without the mark the file has a comment that the notes deny.
  expect(plan(block(['Komentár zo súboru: žiadny']), { ...file, byClaude: undefined }).notes).toBe(block(['Komentár zo súboru: žiadny']));
});

test('a comment that the notes have anywhere else is not marked as Claude’s', () => {
  const marked = (notes, comment, more) => plan(notes, { ...fromFile, comment, byClaude: true, ...more }).details.byClaude === true, long = 'Eva a Ján na dvore u babky';
  for (const notes of [block([`Text na rube / pôvodný komentár: ${long}`], CONTEXT), `Na rube / poznámka: ${long}`, `Iné\n\n${long}\n\nIné`, `Komentár zo súboru (zo skenu img12): „${long}“ (doplnil Claude 1. 2. 2026).`, 'Eva a Ján\n na  dvore u babky',
    `Babka povedala: ${long}, v lete.`, oneLine([`Názov: ${long}`, 'Miesto: neuvedené'])]) expect(marked(notes, long)).toBe(false);
  for (const notes of ['', `${long}bkyn`, block([`Komentár zo súboru: žiadny (krátky popis doplnil Claude: „Leto – ${long}“)`]), 'Eva a Ján']) expect(marked(notes, long)).toBe(true);
  // A short one has to be a whole line or value.
  for (const notes of ['1975', 'Poznámka: 1975', 'Komentár na skene bol „1975“ a nič viac.', block(['Text na rube / pôvodný komentár: 1975'], CONTEXT), oneLine(['Komentár zo súboru: „1975“', 'Miesto: neuvedené'])]) expect(marked(notes, '1975')).toBe(false);
  for (const notes of ['V roku 1975 na dvore.', block([`Súbor na disku: ${FILE}`]), 'Leto 1975']) expect(marked(notes, '1975')).toBe(true);
  // Claude's own title repeats what Claude wrote; a person's paragraph does not.
  const own = block([`Komentár zo súboru: žiadny (krátky popis doplnil Claude: „${long}“)`, `Názov: ${long}`]);
  expect([marked(own, long), marked(`${long}\n\n${own}`, long)]).toEqual([true, false]);
  expect(plan(`${long}\n\n${own}`, { ...fromFile, comment: long, title: long, byClaude: true }).notes).toContain('krátky popis doplnil Claude');
});
test('notes that quote a comment as the family’s and also say that Claude wrote it keep both lines', () => {
  const file = { ...fromFile, comment: 'U babky' }, family = 'Komentár zo súboru: „U babky“', claudes = 'Komentár zo súboru: žiadny (krátky popis doplnil Claude: „U babky“)';
  for (const byClaude of [true, undefined]) for (const [notes, after] of [[block([family, claudes, 'Názov: Na dvore']), block([family, claudes])], [`${block([claudes, 'Miesto: neuvedené'])}\n\n${block([family], CONTEXT)}`, `${block([claudes])}\n\n${block([family], CONTEXT)}`], [`U babky\n\n${block([claudes])}`, `U babky\n\n${block([claudes])}`]]) {
    const { notes: left, details } = plan(notes, { ...file, byClaude }); // a second run changes nothing
    expect([left, details.byClaude]).toEqual([after, undefined]);
  }
  // A mark that the archive has stays, and so do the lines.
  expect(plan(block([family, claudes]), file, { comment: 'U babky', byClaude: true })).toMatchObject({ notes: block([family, claudes]), details: { byClaude: true } });
});
test('an original comment on the back that Claude is also said to have written keeps both lines', () => {
  const claudes = text => `Komentár zo súboru: žiadny (krátky popis doplnil Claude: „${text}“)`, original = text => `Text na rube / pôvodný komentár: ${text}`;
  for (const text of ['U babky', 'Eva a Ján na dvore u babky']) for (const byClaude of [true, undefined]) for (const [notes, after] of [
    [block([original(text), claudes(text), 'Miesto: neuvedené']), block([original(text), claudes(text)])],
    [`${block([claudes(text)])}\n\n${block([original(`„${text}“`)], CONTEXT)}`, `${block([claudes(text)])}\n\n${block([original(`„${text}“`)], CONTEXT)}`],
    [`${block([claudes(text)])}\n\n${oneLine([`Miesto: Vzorov – ${original(text)}`])}`, undefined],
  ]) {
    const file = { ...fromFile, comment: text, byClaude }, first = plan(notes, file), second = plan(first.notes, file, first.details);
    if (after) expect(first.notes).toBe(after);
    for (const line of [original(''), claudes(text)]) expect(first.notes).toContain(line);
    expect([first.details.byClaude, second.details.byClaude, second.notes]).toEqual([undefined, undefined, first.notes]);
  }
  // Another text there says nothing about who wrote the comment.
  expect(plan(block([original('1975'), claudes('U babky')]), { ...fromFile, comment: 'U babky' })).toMatchObject({ notes: block([original('1975')]), details: { byClaude: true } });
});
test('a mark that the archive has already keeps the line that denies it', () => {
  const notes = block(['Komentár zo súboru: „U babky“', 'Miesto: neuvedené']), { title } = fromFile;
  expect(plan(notes, { ...fromFile, comment: 'U babky' }, { title, comment: 'U babky', byClaude: true })).toMatchObject({ notes: block(['Komentár zo súboru: „U babky“']), details: { byClaude: true } });
});
test('why there is a mark, and a title that is a paragraph of the notes', () => {
  const file = { ...fromFile, byClaude: true }, families = `Na dvore\n\n${block(['Miesto: neuvedené'])}`, options = { familyTitles: true };
  const about = (notes, more) => markOf(notes, file, planMove(notes, file, {}, more).details);
  expect(about('Leto')).toEqual({ mark: 'tag only', familyTitle: false });
  expect(about(block(LINES))).toEqual({ mark: 'confirmed', familyTitle: false });
  expect(about(block(['Komentár zo súboru: „cca 1975 – Na dvore“']))).toEqual({ mark: 'quoted', familyTitle: false });
  expect(about(families)).toEqual({ mark: 'tag only', familyTitle: true });
  expect(about(families, options)).toEqual({ mark: 'title', familyTitle: true });
  for (const notes of ['Na dvore, leto', 'Na dvore\n(doplnil Claude)', block(['Názov: Na dvore'])]) expect(about(notes, options)).toEqual({ mark: 'tag only', familyTitle: false });
  expect(planMove(families, file, {}).details.byClaude).toBe(true);
  expect(planMove(families, file, { title: 'Na dvore', byClaude: true }, options).details.byClaude).toBe(true);
});

test('the newest place wins, and an older one that nothing else holds stays together with it', () => {
  const said = block([`Súbor na disku: ${FILE}`], CONTEXT), second = `Nové umiestnenie súboru (Claude 5. 2. 2026, podľa dátumu v aplikácii): ${MOVED}`;
  expect(diskPath(said)).toBe(FILE);
  expect(diskPath(`${second}\n\n${said}`)).toBe(MOVED);
  expect(diskPath(`${said}\n\n${NEW} ${FILE}\n\n${second}`)).toBe(MOVED);
  expect(diskPath(`${NEW} ${MOVED} – premenované podľa dátumu.`)).toBe(MOVED);
  expect(diskPath(`${said}\n\n${NEW} neviem kde`)).toBeUndefined(); // the older one would be wrong
  expect(diskPath(`Súbor na disku: ${FILE}`)).toBeUndefined();
  expect(plan(`${said}\n\n${NEW} ${FILE}`)).toMatchObject({ notes: '', details: { path: FILE } });
  expect(plan(second)).toMatchObject({ notes: '', details: { path: MOVED } });
  expect(plan(`${said}\n\n${second}`)).toMatchObject({ notes: `${said}\n\n${second}`, details: { path: MOVED } });
  expect(plan(`${NEW} ${MOVED} – premenované podľa dátumu.`)).toMatchObject({ notes: `${NEW} ${MOVED} – premenované podľa dátumu.`, details: { path: MOVED } });
});

test('from the context of the archive only file data goes', () => {
  const rest = ['Hodnotenie z revízie: na overenie.', 'Otvorené otázky z revízie: Kto je to?', 'Názov: Na dvore', 'Rub: Eva', 'Text na rube / pôvodný komentár: 1975', 'Dátum je odhad (na disku ca1975).'];
  const { notes, details } = plan(block([`Súbor na disku: ${FILE}`, 'Formát: 9x13 cm', ...rest], CONTEXT));
  expect(notes).toBe(block(rest, CONTEXT));
  expect(details.back).toBeUndefined();
});

test('text on the back goes to its own field', () => {
  expect(plan(block(['Text na rube: „Eva – leto“.', 'Rub: Vzorov', 'Zadná strana: Vzorov']))).toMatchObject({ notes: '', details: { back: 'Eva – leto\nVzorov' } });
  for (const line of ['Text na rube: žiadny', 'Rub: Žiadny.', 'Zadná strana: neuvedené.']) for (const notes of [block([line]), oneLine([line])]) expect([plan(notes).notes, plan(notes).details]).toEqual(['', fromFile]);
  expect(plan(block(['Text na rube: „Eva“'], CONTEXT))).toMatchObject({ notes: '', details: { back: 'Eva' } });
  for (const line of ['Text na rube: rub nebol skenovaný – Tvár neoznačená.', 'Rub: Eva – Poznámka: písané ceruzkou']) expect(plan(oneLine([line]))).toMatchObject({ notes: oneLine([line]), details: fromFile });
});

test('what people wrote is unchanged, also with odd spaces', () => {
  const people = '  Babka  povedala:\n\t– Miesto: neuvedené  \n Názov: Na dvore ', end = 'Otvorené otázky:\n– Kto je to?  ';
  expect(plan(`${block(LINES)}\n\n${people}\n \n\n${oneLine(LINES)}\n\n${end}`).notes).toBe(`${people}\n \n\n${end}`);
  expect(plan(`${people}\r\n\r\n${block(LINES)}\n`).notes).toBe(`${people}\r`);
  // Written right under a block, it belongs to the line above it.
  expect(plan(`${block(['Názov: Na dvore', 'Miesto: neuvedené'])}\nBabka vie viac.`).notes).toBe(`${block(['Miesto: neuvedené'])}\nBabka vie viac.`);
  for (const heading of ['Metadáta zo súboru (doplnil Claude 1. 2. 2026, opravila Eva):', 'Metadáta zo súboru (doplnil Claude 1. 2. 2026): Eva to vie lepšie'])
    expect(plan(block(['Názov: Na dvore'], heading))).toMatchObject({ notes: heading, kept: [heading] });
  for (const notes of ['', people, `Poznámka\n\n ${META}\n– Názov: Na dvore`, `K fotke: ${META} – Názov: Na dvore`, META]) expect(plan(notes)).toMatchObject({ notes, details: fromFile, removed: [] });
});
test('a label inside a quotation starts no new line', () => {
  const line = 'Komentár zo súboru: „Dvor – Miesto: neuvedené – leto“';
  expect(plan(oneLine([line, 'Názov: Na dvore'])).notes).toBe(oneLine([line]));
});

test('details that are there are never replaced, and only what they hold leaves the notes', () => {
  const stored = { path: 'Inde\\img12.tif', back: 'Eva', title: 'Iný názov', printSize: '10 × 15 cm' };
  const { notes, details } = plan(block(LINES.concat('Rub: Ján', 'Zadná strana: Eva')), { ...fromFile, printSize: '9 × 13 cm', printSizeCalculated: true, byClaude: true }, stored);
  expect(details).toEqual({ ...fromFile, ...stored, byClaude: true }); // the notes say so of the comment
  expect(notes).toBe(block([LINES[0], LINES[2], 'Rub: Ján']));
  expect(planMove('', { ...fromFile, byClaude: true }, { title: 'Iný názov' }).details.byClaude).toBeUndefined();
});
test('without the file only what the notes themselves give is moved', () => {
  const { notes, details } = plan(block(LINES), {});
  expect(details).toEqual({ path: FILE });
  expect(notes).toBe(block(LINES.filter((_, index) => ![0, 6, 7].includes(index))));
});
test('a lost or an invented line is noticed', () => {
  const before = block(['Miesto: neuvedené', 'Popis: Dvor']);
  expect(unaccounted(before, { notes: '', removed: [] })).toHaveLength(3);
  expect(unaccounted(before, { notes: `${before}\nEva`, removed: [] })).toEqual(['Eva']);
  expect(unaccounted(oneLine(['Miesto: neuvedené', 'Popis: Dvor']), { notes: META, removed: [{ line: 'Miesto: neuvedené' }] })).not.toEqual([]);
});

test('odd spaces in a block on one line are no alarm, a changed word is', () => {
  const notes = `${META} – Miesto: neuvedené   – Osoby: susedia  – Názov: Na dvore  `;
  expect(plan(notes)).toMatchObject({ notes: `${META} – Osoby: susedia `, removed: [{ why: 'says nothing' }, { why: 'in details' }] });
  const { notes: after, removed } = planMove(notes, fromFile);
  expect(unaccounted(notes, { notes: after.replace('susedia', 'susedi'), removed })).not.toEqual([]);
});

// --- The script

const scan = (keywords = fromFile.keywords, comment = fromFile.comment) => tiff({ main: {
  0x0100: long(1063), 0x0101: long(1535), 0x0111: long(9), 0x011a: rational([300, 1]), 0x011b: rational([300, 1]), 0x0128: short(2), 0x0131: ascii('metadata by Claude'),
  0x9c9b: windowsText(fromFile.title), 0x9c9c: windowsText(comment), 0x9c9e: windowsText(keywords.join(';')),
} });
const signedBy = (by, via) => ({ changedBy: by, changedVia: via });
/** Like the cloud database: records are copies, and a transaction whose records changed meanwhile starts again. */
const database = data => {
  const copy = value => value === undefined ? undefined : structuredClone(value), key = (collection, id) => `${collection}/${id}`;
  const records = new Map(Object.entries(data).flatMap(([collection, all]) => Object.entries(all).map(([id, value]) => [key(collection, id), copy(value)])));
  const snapshot = (name, fields) => { const value = copy(records.get(name)); return { id: name.split('/')[1], exists: Boolean(value), data: () => fields && value ? Object.fromEntries(Object.entries(value).filter(([field]) => fields.includes(field))) : value }; };
  const db = {
    records, writes: 0, running: 0, most: 0, beforeCommit: undefined,
    get: (collection, id) => copy(records.get(key(collection, id))), put: (collection, id, value) => { records.set(key(collection, id), copy(value)); },
    collection: name => {
      const all = fields => ({ get: async () => ({ docs: [...records.keys()].filter(entry => entry.startsWith(`${name}/`)).map(entry => snapshot(entry, fields)) }) });
      return { ...all(), select: (...fields) => all(fields), doc: id => ({ name: key(name, id) }) };
    },
    runTransaction: async change => {
      db.most = Math.max(db.most, ++db.running);
      try {
        for (let tries = 0; tries < 5; tries++) {
          const read = new Map(), written = new Map();
          await change({
            get: async ({ name }) => { if (written.size) throw new Error('Read after a write'); read.set(name, JSON.stringify(records.get(name))); await null; return snapshot(name); },
            set: (ref, value) => { if (JSON.stringify(value) !== JSON.stringify(copy(value))) throw new Error('Not storable'); written.set(ref.name, copy(value)); },
          });
          await db.beforeCommit?.([...read.keys()], [...written.keys()]);
          if ([...read].some(([name, value]) => JSON.stringify(records.get(name)) !== value)) continue;
          for (const [name, value] of written) { records.set(name, value); db.writes++; }
          return;
        }
        throw new Error('Too much contention');
      } finally { db.running--; }
    },
  };
  return db;
};

const NOTES = `Poznámka od Evy\n\n${block([...LINES, 'Popis: Dvaja na dvore.'])}`, AFTER = `Poznámka od Evy\n\n${block(['Popis: Dvaja na dvore.'])}`;
const DETAILS = { ...fromFile, path: FILE, byClaude: true };
let home;
test.beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'move-')); });
test.afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
/** An invented archive with its scans; `more` are photos: [notes, file details, fields of the photo]. */
const setUp = (more = {}, project = 'demo-family') => {
  const file = path.join(home, 'scans', FILE.replaceAll('\\', '/')), key = path.join(home, 'key', 'key.json'), report = path.join(home, 'out', 'report.json');
  for (const name of [file, key, report]) fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(file, scan());
  fs.writeFileSync(key, JSON.stringify({ project_id: project }));
  const all = { p1: [NOTES], ...more }, pick = part => Object.fromEntries(Object.entries(all).flatMap(([id, values]) => values[part] === undefined ? [] : [[id, values[part]]]));
  const db = database({
    photos: Object.fromEntries(Object.entries(all).map(([id, [, , photo]]) => [id, { fileName: 'img12.jpg', description: 'x', ...photo }])),
    photoNotes: Object.fromEntries(Object.entries(pick(0)).map(([id, notes]) => [id, { notes, ...signedBy('eva@example.invalid', 'app') }])), photoFiles: pick(1),
  });
  const printed = [], call = async (...args) => { printed.length = 0; return run(['--key', key, ...args], { connect: async () => db, log: text => printed.push(String(text)) }); };
  return { db, file, report, key, printed, call, makeReport: (...args) => call('--folder', path.join(home, 'scans'), '--report', report, ...args), apply: () => call('--apply', '--report', report),
    read: () => JSON.parse(fs.readFileSync(report, 'utf8')), backups: () => fs.readdirSync(path.dirname(key)).filter(name => name !== 'key.json').map(name => path.join(path.dirname(key), name)) };
};
const statusOf = ({ read }, id = 'p1') => { const { status, reason } = read().photos.find(photo => photo.id === id); return reason ?? status; };

test('a report writes nothing to the archive and prints no texts', async () => {
  const archive = setUp({ p2: ['Nič o súbore'], p3: [undefined] }), state = fs.statSync(archive.file);
  expect(await archive.makeReport()).toBe(0);
  expect(archive.db.writes).toBe(0);
  expect([fs.statSync(archive.file).mtimeMs, fs.readFileSync(archive.file).equals(scan())]).toEqual([state.mtimeMs, true]);
  const printed = archive.printed.join('\n');
  expect(printed).toContain('lines unaccounted for: 0');
  expect(printed).not.toMatch(/dvore|Vzor|Eva|p1/);
  expect(archive.read().photos.find(({ id }) => id === 'p1')).toMatchObject({ status: 'move', scanId: 'p1-legacy-v1', before: NOTES, after: AFTER, added: DETAILS, file: 'read' });
  expect([statusOf(archive, 'p2'), statusOf(archive, 'p3')]).toEqual(['nothing', 'nothing']);
  const text = fs.readFileSync(archive.report.replace('.json', '.txt'), 'utf8');
  for (const part of [NOTES, AFTER, 'Popis: Dvaja na dvore.']) expect(text).toContain(part);
});

test('apply moves, a second time changes nothing, and restore puts everything back', async () => {
  const other = { fileName: 'old.jpg', keywords: ['x'] }, archive = setUp({ p2: [NOTES, { scans: { 's2~p9~base': other }, ...signedBy('eva@example.invalid', 'app') }] });
  await archive.makeReport();
  expect(await archive.apply()).toBe(0);
  expect(archive.db.get('photoNotes', 'p1')).toEqual({ notes: AFTER, ...signedBy('script', 'script') });
  expect(archive.db.get('photoFiles', 'p1')).toEqual({ scans: { 'p1-legacy-v1': DETAILS }, ...signedBy('script', 'script') });
  expect(archive.db.get('photoFiles', 'p2').scans).toEqual({ 's2~p9~base': other, 'p2-legacy-v1': DETAILS });
  expect(archive.db.get('photos', 'p1')).toEqual({ fileName: 'img12.jpg', description: 'x' });
  const [backup] = archive.backups(), saved = JSON.parse(fs.readFileSync(backup, 'utf8')), { writes } = archive.db;
  expect(saved.notes.p1.notes).toBe(NOTES);
  expect(await archive.apply()).toBe(0);
  expect([archive.db.writes, archive.printed.join('\n').includes('already moved: 2')]).toEqual([writes, true]);
  // Also with the backup of the second run.
  expect(await archive.call('--restore', archive.backups().find(name => name !== backup))).toBe(0);
  expect(archive.db.get('photoNotes', 'p1').notes).toBe(NOTES);
  expect(archive.db.get('photoFiles', 'p1').scans).toEqual({});
  expect(archive.db.get('photoFiles', 'p2').scans).toEqual({ 's2~p9~base': other });
  const restored = archive.db.writes;
  expect(await archive.call('--restore', backup)).toBe(0);
  expect(archive.db.writes).toBe(restored);
  // A new report after a move has nothing left to do.
  await archive.makeReport(); await archive.apply(); await archive.makeReport();
  expect(statusOf(archive)).toBe('nothing');
});

test('what changed since the report is left alone', async () => {
  const archive = setUp({ p2: [NOTES], p3: [NOTES], p4: [NOTES], p5: [NOTES] });
  await archive.makeReport();
  archive.db.put('photoNotes', 'p1', { notes: `${NOTES}\nEva` });
  archive.db.put('photoFiles', 'p2', { scans: { 'p2-legacy-v1': { back: 'Eva' } }, ...signedBy('eva@example.invalid', 'app') });
  archive.db.records.delete('photos/p3');
  archive.db.put('photos', 'p4', { fileName: 'img12.jpg', originalRevision: 'turned' });
  // Saved between reading and writing of the transaction.
  let once = true;
  archive.db.beforeCommit = (_, written) => { if (once && written.includes('photoNotes/p5')) { once = false; archive.db.put('photoNotes', 'p5', { notes: 'Úplne nové' }); } };
  expect(await archive.apply()).toBe(0);
  expect(['p1', 'p2', 'p3', 'p4', 'p5'].map(id => archive.db.get('photoNotes', id).notes)).toEqual([`${NOTES}\nEva`, NOTES, NOTES, NOTES, 'Úplne nové']);
  expect(archive.db.get('photoFiles', 'p2').scans).toEqual({ 'p2-legacy-v1': { back: 'Eva' } });
  expect(['p1', 'p3', 'p4', 'p5'].map(id => archive.db.get('photoFiles', id))).toEqual([undefined, undefined, undefined, undefined]);
  expect(archive.db.writes).toBe(0);
  for (const reason of ['the notes changed since the report: 2', 'the file details changed since the report: 1', 'the photo is gone: 1', 'the scan is gone: 1']) expect(archive.printed.join('\n')).toContain(reason);
});

test('restore leaves alone what changed since the move', async () => {
  const archive = setUp({ p2: [NOTES], p3: [NOTES] });
  await archive.makeReport(); await archive.apply();
  archive.db.put('photoNotes', 'p1', { notes: `${AFTER}\nEva` });
  const changed = { scans: { 'p2-legacy-v1': { ...DETAILS, printSize: '10 × 15 cm' } }, ...signedBy('eva@example.invalid', 'app') };
  archive.db.put('photoFiles', 'p2', changed);
  expect(await archive.call('--restore', archive.backups()[0])).toBe(0);
  // The details stay with the changed notes, or their texts would be nowhere.
  expect([archive.db.get('photoNotes', 'p1').notes, archive.db.get('photoFiles', 'p1').scans['p1-legacy-v1']]).toEqual([`${AFTER}\nEva`, DETAILS]);
  expect([archive.db.get('photoNotes', 'p2').notes, archive.db.get('photoFiles', 'p2')]).toEqual([NOTES, changed]);
  expect([archive.db.get('photoNotes', 'p3').notes, archive.db.get('photoFiles', 'p3').scans]).toEqual([NOTES, {}]);
});

test('details that a person edited are skipped, others are only completed', async () => {
  const eva = signedBy('eva@example.invalid', 'app'), uploaded = { fileName: 'img12.jpg', title: 'Na dvore', keywords: fromFile.keywords, originalScan: 'img12', printSize: '9 × 13 cm' };
  const entry = (id, details, by = eva) => ({ scans: { [`${id}-legacy-v1`]: details }, ...by });
  const archive = setUp({
    p1: [NOTES, entry('p1', { back: 'Eva' })], p2: [NOTES, entry('p2', { ...uploaded, printSize: '10 × 15 cm' })], p3: [NOTES, entry('p3', { fileName: 'img12.jpg', title: 'Na dvore', originalScan: 'img12', keywords: ['pôvodný sken: img12'] })], // the size was emptied
    p4: [NOTES, entry('p4', uploaded)], p5: [NOTES, entry('p5', { title: 'Na dvore', path: FILE }, signedBy('script', 'script'))],
  });
  await archive.makeReport();
  expect(['p1', 'p2', 'p3', 'p4', 'p5'].map(id => statusOf(archive, id))).toEqual([...Array(3).fill('a person edited the file details'), 'move', 'move']);
  await archive.apply();
  expect(archive.db.get('photoFiles', 'p4').scans['p4-legacy-v1']).toEqual({ ...DETAILS, fileName: 'img12.jpg' });
  expect(archive.db.get('photoFiles', 'p5').scans['p5-legacy-v1']).toEqual(DETAILS);
  expect(archive.db.get('photoNotes', 'p1').notes).toBe(NOTES);
});

test('the details belong to the scan that the path names', async () => {
  const other = fileName => ({ id: 's2', fileName, originalUrl: 'x' });
  const archive = setUp({
    p2: [NOTES, undefined, { fileName: 'img40.jpg', originalRevision: 'r1', otherScans: [other('img12.jpg')] }], p3: [NOTES, undefined, { otherScans: [other('img12-2.jpg')] }], p4: [NOTES, undefined, { fileName: 'img40.jpg' }],
    p5: [`${NOTES}\n\n${block([`Súbor na disku: ${FILE.replace('img12', 'img40')}`], CONTEXT)}`, undefined, { otherScans: [other('img40.jpg')] }], p6: [NOTES, undefined, { fileName: 'img40.jpg', otherScans: [other('img41.jpg')] }],
    p7: [NOTES, undefined, { notes: 'old' }], p8: [undefined, undefined, { notes: NOTES }],
  });
  await archive.makeReport();
  expect(archive.read().photos.find(({ id }) => id === 'p2').scanId).toBe('s2');
  expect(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p8'].map(id => statusOf(archive, id))).toEqual(['move', 'move', ...Array(4).fill('not certain which scan the file is'), 'the notes are still in the record of the photo']);
});

test('a missing or damaged file, and a path that leads out of the folder', async () => {
  const at = file => block([`Súbor na disku: ${file}`, 'Názov: Na dvore', 'Miesto: neuvedené']);
  const archive = setUp({ p2: [at('Vzorový archív\\1975\\chýba_img12.tif')], p3: [at('Vzorový archív\\1975\\zly_img12.tif')], p4: [at('..\\key\\img12.tif')] });
  fs.writeFileSync(path.join(path.dirname(archive.file), 'zly_img12.tif'), scan().subarray(0, 20));
  fs.writeFileSync(path.join(home, 'key', 'img12.tif'), scan());
  await archive.makeReport();
  const photos = Object.fromEntries(archive.read().photos.map(photo => [photo.id, photo]));
  expect(photos.p2).toMatchObject({ file: 'missing', added: { path: 'Vzorový archív\\1975\\chýba_img12.tif' }, after: block(['Názov: Na dvore']) });
  expect(photos.p3).toMatchObject({ file: 'unreadable', after: block(['Názov: Na dvore']) });
  expect(photos.p3.added).toEqual({ path: 'Vzorový archív\\1975\\zly_img12.tif' });
  expect(statusOf(archive, 'p4')).toBe('the path leads out of the folder');
});

test('parts are repeated alone and joined into one report', async () => {
  const archive = setUp({ p2: [NOTES], p3: [NOTES] });
  await archive.makeReport('--part', '2/2');
  expect(fs.existsSync(archive.report)).toBe(false);
  expect(await archive.apply()).toBe(1); // not complete
  archive.db.put('photoNotes', 'p1', { notes: 'Nové' }); // all parts are about the same state
  await archive.makeReport('--part', '1/2');
  expect(archive.read().photos.map(({ id, before }) => [id, before === NOTES])).toEqual([['p1', true], ['p2', true], ['p3', true]]);
  await archive.makeReport('--part', '1/2');
  expect(archive.read().photos).toHaveLength(3);
  // The archive read anew makes the other part outdated.
  await archive.makeReport('--part', '1/2', '--new');
  expect(fs.existsSync(archive.report)).toBe(false);
  await archive.makeReport('--part', '2/2');
  expect(archive.read().photos[0].before).toBe('Nové');
});

test('refuses what is not certain before it writes anything', async () => {
  const archive = setUp(), inside = path.join(import.meta.dirname, '..', 'move-report.json');
  expect(await archive.call('--apply')).toBe(1);
  expect(await archive.apply()).toBe(1); // no report
  expect(await archive.call('--folder', path.join(home, 'scans'), '--report', inside)).toBe(1);
  expect(await archive.call('--folder', path.join(home, 'scans'), '--report', path.join(home, 'scans', 'report.json'))).toBe(1);
  expect(await archive.call('--folder', path.join(home, 'scans'), '--report', archive.key)).toBe(1);
  expect(await archive.makeReport('--aply')).toBe(1);
  expect(fs.existsSync(inside)).toBe(false);
  await archive.makeReport();
  const report = archive.read(), write = change => { const next = structuredClone(report); change(next); fs.writeFileSync(archive.report, JSON.stringify(next)); };
  for (const change of [next => { next.project = 'another'; }, next => { next.photos[0].after = ''; }, next => { next.photos[0].added.title = 'Iné'; }]) { write(change); expect(await archive.apply()).toBe(1); }
  write(() => {});
  // A backup must not land in a repository either.
  fs.mkdirSync(path.join(home, 'key', '.git'));
  expect(await archive.apply()).toBe(1);
  expect([archive.db.writes, archive.backups().filter(name => name.endsWith('.json'))]).toEqual([0, []]);
  fs.rmdirSync(path.join(home, 'key', '.git'));
  expect(await archive.apply()).toBe(0);
  const [backup] = archive.backups();
  fs.writeFileSync(archive.key, JSON.stringify({ project_id: 'another' }));
  const { writes } = archive.db;
  expect(await archive.call('--restore', backup)).toBe(1);
  expect(archive.db.writes).toBe(writes);
});

test('the backup is complete before the first change, and a broken run can go on', async () => {
  const archive = setUp(Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`q${index}`, [NOTES]])));
  await archive.makeReport();
  let count = 0;
  archive.db.beforeCommit = () => {
    const [backup] = archive.backups();
    expect(Object.keys(JSON.parse(fs.readFileSync(backup, 'utf8')).notes)).toHaveLength(21);
    if (++count > 7) throw new Error('No connection');
  };
  expect(await archive.apply()).toBe(1);
  expect(archive.db.most).toBeLessThanOrEqual(4);
  archive.db.beforeCommit = undefined;
  expect(await archive.apply()).toBe(0);
  for (const { id } of archive.read().photos) expect([archive.db.get('photoNotes', id).notes, archive.db.get('photoFiles', id).scans[`${id}-legacy-v1`]]).toEqual([AFTER, DETAILS]);
});

test('reading only parts of a file gives what the whole file gives', async () => {
  const camera = { main: { 0x010f: ascii('Vzor'), 0x9c9c: windowsText('U babky'), 700: raw(xmp(xmpList('dc:subject', 'Bag', 'Osoba: Eva Vzorová')), 1), 0x0111: long(8) }, exif: { 0x9003: ascii('1999:05:06 07:08:09') }, gps: { 1: ascii('N'), 2: rational([48, 1], [30, 1], [0, 1]), 3: ascii('E'), 4: rational([17, 1], [0, 1], [0, 1]) } };
  for (const [name, bytes] of [['a.tif', scan()], ['b.tif', tiff(camera)], ['c.tif', tiff({ ...camera, little: false })], ['d.jpg', jpeg({ exif: tiff(camera), perInch: 300 })], ['e.tif', Buffer.alloc(3)], ['f.tif', tiff(camera).subarray(0, 300)]]) {
    const file = path.join(home, name);
    fs.writeFileSync(file, bytes);
    expect(readFileMetadata(await readParts(file))).toEqual(readFileMetadata(bytes));
  }
});

test('the first photos only, then the rest, and one restore for both', async () => {
  const archive = setUp(Object.fromEntries(['p2', 'p3', 'p4', 'p5'].map(id => [id, [NOTES]]))), ids = ['p1', 'p2', 'p3', 'p4', 'p5'];
  const moved = () => ids.filter(id => archive.db.get('photoNotes', id).notes === AFTER);
  await archive.makeReport();
  archive.db.put('photoNotes', 'p1', { notes: 'Nové' }); // is not one of the first
  for (const count of ['0', 'x', '1.5']) expect(await archive.call('--apply', '--report', archive.report, '--first', count)).toBe(1);
  expect(await archive.makeReport('--first', '2')).toBe(1);
  expect(await archive.call('--apply', '--report', archive.report, '--first', '2')).toBe(0);
  expect(moved()).toEqual(['p2', 'p3']);
  expect(archive.printed.join('\n')).toContain('still to move: 2');
  await archive.call('--apply', '--report', archive.report, '--first', '1');
  expect(moved()).toEqual(['p2', 'p3', 'p4']);
  // Also with a new report, which knows nothing of the first photos.
  await archive.makeReport();
  expect(await archive.apply()).toBe(0);
  expect(moved()).toEqual(['p2', 'p3', 'p4', 'p5']);
  expect(await archive.call('--restore', archive.backups().sort().at(-1))).toBe(0);
  expect(ids.map(id => archive.db.get('photoNotes', id).notes)).toEqual(['Nové', NOTES, NOTES, NOTES, NOTES]);
  expect(ids.slice(1).map(id => archive.db.get('photoFiles', id).scans)).toEqual([{}, {}, {}, {}]);
});

test('a photo that was moved twice goes back to its first notes', async () => {
  const archive = setUp(), away = `${archive.file}.away`;
  fs.renameSync(archive.file, away); // without the file only a part is moved
  await archive.makeReport(); await archive.apply();
  const between = archive.db.get('photoNotes', 'p1').notes;
  fs.renameSync(away, archive.file);
  await archive.makeReport(); await archive.apply();
  expect([between === NOTES, between === AFTER, archive.db.get('photoNotes', 'p1').notes]).toEqual([false, false, AFTER]);
  const newest = archive.backups().sort().at(-1);
  expect(await archive.call('--restore', newest)).toBe(0);
  expect([archive.db.get('photoNotes', 'p1').notes, archive.db.get('photoFiles', 'p1').scans]).toEqual([NOTES, {}]);
  // What somebody wrote between the two moves stays.
  await archive.apply();
  archive.db.put('photoNotes', 'p1', { notes: `${NOTES}\nEva` });
  await archive.makeReport(); await archive.apply();
  expect(await archive.call('--restore', archive.backups().sort().at(-1))).toBe(0);
  expect(archive.db.get('photoNotes', 'p1').notes).toBe(`${NOTES}\nEva`);
});

test('earlier backups count only when they are of the same archive', async () => {
  const other = setUp({}, 'family-test');
  await other.makeReport(); await other.apply();
  const archive = setUp({}, 'family'), own = () => archive.backups().filter(name => /backup-family-\d/.test(name)).sort(), moves = () => JSON.parse(fs.readFileSync(own().at(-1), 'utf8')).moves;
  await archive.makeReport();
  // Even a damaged one of the other archive is no reason to stop.
  fs.writeFileSync(archive.backups().find(name => name.includes('family-test')), '{');
  expect(await archive.apply()).toBe(0);
  expect(moves()).toHaveLength(1);
  // Its name may be changed, its content says whose it is.
  const foreign = JSON.parse(fs.readFileSync(own()[0], 'utf8')), { checksum: _, ...data } = { ...foreign, project: 'family-2' };
  data.moves = [{ ...data.moves[0], id: 'foreign' }];
  fs.writeFileSync(own()[0].replace('backup-family-2', 'backup-family-1'), JSON.stringify({ ...data, checksum: createHash('sha256').update(JSON.stringify(data)).digest('hex') }));
  expect(await archive.apply()).toBe(0);
  expect(moves().map(({ id }) => id)).toEqual(['p1']);
});

test('a damaged earlier backup stops apply, and is named', async () => {
  const archive = setUp();
  await archive.makeReport(); await archive.apply();
  const [backup] = archive.backups(), whole = fs.readFileSync(backup, 'utf8'), { writes } = archive.db;
  archive.db.put('photoNotes', 'p1', { notes: NOTES }); archive.db.put('photoFiles', 'p1', { scans: {} });
  for (const damaged of ['{', whole.replace('"count": 1', '"count": 2')]) {
    fs.writeFileSync(backup, damaged);
    expect(await archive.apply()).toBe(1);
    expect(archive.printed.join('\n')).toContain(path.basename(backup));
    expect([archive.db.writes, archive.backups()]).toEqual([writes, [backup]]);
  }
});

test('restore leaves a photo alone whose details are as before the move', async () => {
  const archive = setUp({ p2: [NOTES], p3: [NOTES, { scans: { 'p3-legacy-v1': DETAILS }, ...signedBy('script', 'script') }] });
  await archive.makeReport(); await archive.apply();
  // Somebody else took the details of p1 back. The move of p3 had none to add.
  archive.db.put('photoFiles', 'p1', { scans: {} });
  expect(await archive.call('--restore', archive.backups()[0])).toBe(0);
  expect(['p1', 'p2', 'p3'].map(id => archive.db.get('photoNotes', id).notes)).toEqual([AFTER, NOTES, NOTES]);
  expect(archive.db.get('photoFiles', 'p3').scans).toEqual({ 'p3-legacy-v1': DETAILS });
  for (const line of ['left alone, the move is not in place any more: 1', 'put back: 2']) expect(archive.printed).toContain(line);
});

test('restore says once per photo what became of it', async () => {
  const archive = setUp({ p2: [NOTES], p3: [NOTES] }), away = `${archive.file}.away`;
  fs.renameSync(archive.file, away);
  await archive.makeReport(); await archive.apply();
  fs.renameSync(away, archive.file);
  await archive.makeReport(); await archive.apply();
  archive.db.put('photoNotes', 'p2', { notes: `${AFTER}\nEva` });
  const newest = archive.backups().sort().at(-1), told = () => archive.printed.filter(line => !line.startsWith('Stopping')).sort();
  expect(JSON.parse(fs.readFileSync(newest, 'utf8')).moves).toHaveLength(6);
  expect(await archive.call('--restore', newest)).toBe(0);
  expect(told()).toEqual(['left alone, the notes changed since the move: 1', 'put back: 2']);
  expect(await archive.call('--restore', newest)).toBe(0);
  expect(told()).toEqual(['already as before: 2', 'left alone, the notes changed since the move: 1']);
});

test('a backup that is not whole restores nothing', async () => {
  const archive = setUp({ p2: [NOTES] });
  await archive.makeReport(); await archive.apply();
  const [backup] = archive.backups(), whole = JSON.parse(fs.readFileSync(backup, 'utf8')), { writes } = archive.db;
  expect(whole.count).toBe(2);
  for (const change of [data => { data.moves.pop(); }, data => { data.moves.pop(); data.count = 1; }, data => { delete data.moves[1].before; }, data => { delete data.checksum; }, data => { data.moves[0].before = 'x'; }, data => { delete data.moves; }]) {
    const next = structuredClone(whole);
    change(next);
    fs.writeFileSync(backup, JSON.stringify(next));
    expect(await archive.call('--restore', backup)).toBe(1);
    expect(archive.printed.join('\n')).toContain('The backup is not whole');
  }
  expect(archive.db.writes).toBe(writes);
  fs.writeFileSync(backup, JSON.stringify(whole));
  expect(await archive.call('--restore', backup)).toBe(0);
  expect(archive.db.get('photoNotes', 'p2').notes).toBe(NOTES);
});

test('the report counts the marks, and keeps the decision about the titles for apply', async () => {
  const tagged = `Na dvore\n\n${block([`Súbor na disku: ${FILE}`], CONTEXT)}`, quoted = `cca 1975 – Na dvore\n\n${tagged}`;
  const archive = setUp({ p2: [tagged], p3: [quoted] }), says = (...lines) => { for (const line of lines) expect(archive.printed.join('\n')).toContain(line); };
  await archive.makeReport();
  says('confirmed by the notes: 1', 'by the tag only: 1', 'not marked, the notes quote the comment: 1', 'title is a paragraph of the notes: 1');
  expect(fs.readFileSync(archive.report.replace('.json', '.txt'), 'utf8')).toMatch(/p2\t1975\t/);
  await archive.makeReport('--part', '1/2', '--family-titles');
  await archive.makeReport('--part', '2/2'); // of the other decision
  expect(fs.existsSync(archive.report)).toBe(false);
  await archive.makeReport('--part', '2/2', '--family-titles');
  says('not marked, the title is the family’s: 1');
  expect(await archive.call('--apply', '--report', archive.report, '--family-titles')).toBe(1);
  expect(await archive.apply()).toBe(0);
  expect(['p1', 'p2', 'p3'].map(id => archive.db.get('photoFiles', id).scans[`${id}-legacy-v1`].byClaude)).toEqual([true, undefined, undefined]);
});
