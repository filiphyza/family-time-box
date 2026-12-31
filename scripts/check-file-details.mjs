#!/usr/bin/env node
// Compares what the app reads from the scans' files with what Windows shows, and the dates in the comments with the
// folders' years. Only reads the scans. Prints numbers only; the texts go to --out, which may not be in a git checkout.
//
//   node scripts/check-file-details.mjs --folder <folder with a folder for each year> --out <folder> [--sample 300] [--part 1/6] [--others]
//
// Without --part all six parts run, one after another. Every run ends with the sum of the parts in --out that were made
// with the same code and files, and with PASS (exit code 0) or NOT PASS. --others takes the folders not named with a year.
//
// Equal to the comparison:
// - texts, but for line ends of any kind, spaces and empty lines at the ends, and spaces at the end of a line;
// - authors as a set, split at ";", as Windows has its own order;
// - keywords, when the app's list is exactly Windows' words, each once and without spaces at the ends, in any order.
//   A keyword with a comma Windows shows whole and once more in pieces. Such a piece is left out only when a look at the
//   file, without the app's reader, understands every place for keywords, finds the whole keyword and not the piece.
//   When the look cannot tell, the keywords of a file with such a keyword count as different.
// A text that only the app finds is counted apart: Windows does not show every field.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIELDS = { title: 'System.Title', comment: 'System.Comment', keywords: 'System.Keywords', author: 'System.Author', subject: 'System.Subject' };
const MOST_LINES = 100;
const root = fileURLToPath(new URL('..', import.meta.url)), ownCode = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
const args = process.argv.slice(2), option = name => args.includes(name) ? args[args.indexOf(name) + 1] ?? '' : undefined;
const stop = message => { console.error(message); console.log('NOT PASS'); process.exit(1); };
// Messages of the system name files, which are private.
process.on('uncaughtException', error => stop(`Stopped by an error (${error.code ?? error.name}).`));

const folder = option('--folder'), out = option('--out'), others = args.includes('--others');
const [, size] = /^([1-9]\d*)$/.exec(option('--sample') ?? '300') ?? [], [, part, parts] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(option('--part') ?? '1/6')?.map(Number) ?? [];
if (!folder || !fs.existsSync(folder) || !out || !size) stop('Pass --folder <scans> and --out <folder outside the repository> [--sample 300] [--part 1/6] [--others].');
if (!part || part > parts) stop('--part is two whole numbers, such as 1/6.');

const inside = (file, parent) => { const way = path.relative(fs.realpathSync.native(parent), file); return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way); };
// Checked before the folder is made; a part of the path that exists already may be a link.
let existing = path.resolve(out);
while (!fs.existsSync(existing)) existing = path.dirname(existing);
const target = path.join(fs.realpathSync.native(existing), path.relative(existing, path.resolve(out)));
const inCheckout = at => fs.existsSync(path.join(at, '.git')) || path.dirname(at) !== at && inCheckout(path.dirname(at));
if (inCheckout(target) || inside(target, root) || inside(target, folder)) stop('--out has to be outside any git checkout and outside the scans.');
fs.mkdirSync(target, { recursive: true });
const own = name => path.join(target, `check-file-details-${others ? 'others' : 'years'}-${size}-${name}`), partFile = number => own(`part-${number}-of-${parts}.json`);
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 1));

const isYear = name => /^\d{4}$/.test(name), isPicture = file => /\.(tiff?|jpe?g|png|webp)$/i.test(file);
/** The same files each time: the folders take turns until the sample is full, and each gives files evenly spread over it. */
const chooseSample = () => {
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  let links = 0;
  // Node's own recursive reading follows links, also in a circle.
  const filesIn = (at, deep, below = '') => fs.readdirSync(path.join(at, below), { withFileTypes: true }).flatMap(entry => {
    const file = path.join(below, entry.name);
    if (entry.isSymbolicLink()) links++;
    return entry.isFile() ? [file] : deep && entry.isDirectory() ? filesIn(at, deep, file) : [];
  });
  const all = fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => ({ year: name, taken: 0, found: filesIn(path.join(folder, name), true) }))
    .map(entry => ({ ...entry, files: entry.found.filter(isPicture).sort(compare).map(file => path.join(folder, entry.year, file)) })).sort((a, b) => compare(a.year, b.year));
  const used = all.filter(({ year }) => isYear(year) !== others), unused = all.filter(({ year }) => isYear(year) === others), loose = filesIn(folder, false);
  const pictures = list => list.reduce((sum, { files }) => sum + files.length, 0);
  for (let left = Number(size), before = 0; left && left !== before;) {
    before = left;
    for (const entry of used) if (left && entry.taken < entry.files.length) { entry.taken++; left--; }
  }
  console.log(`${used.length} folders ${others ? 'without' : 'with'} a year, with ${pictures(used)} pictures; ${used.filter(({ taken }) => taken).length} folders take part`);
  console.log(`Left out: ${pictures(unused)} pictures in ${unused.length} folders ${others ? 'with' : 'without'} a year, ${loose.filter(isPicture).length} directly in the scan folder, ${[...loose, ...all.flatMap(({ found }) => found)].filter(file => !isPicture(file)).length} files of other kinds, ${links} links to files or folders`);
  return used.flatMap(({ year, taken, files }) => Array.from({ length: taken }, (_, at) => ({ year, file: files[Math.floor((at + 0.5) * files.length / taken)] })));
};
const stateOf = file => { const { size, mtimeNs } = fs.statSync(file, { bigint: true }); return `${size} ${mtimeNs}`; };

/** What Windows shows, for each file a list of values for each field. */
const askWindows = (files, number) => {
  if (!files.length) return [];
  const [list, answer, errors] = ['ask.json', 'answer.json', 'errors.txt'].map(name => own(`part-${number}-of-${parts}-${name}`));
  fs.writeFileSync(list, JSON.stringify(files));
  fs.rmSync(answer, { force: true });
  const quoted = text => `'${text.replaceAll("'", "''")}'`;
  const script = `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$shell = New-Object -ComObject Shell.Application
$files = [IO.File]::ReadAllText(${quoted(list)}) | ConvertFrom-Json
$rows = foreach ($file in $files) {
  $item = $shell.Namespace([IO.Path]::GetDirectoryName($file)).ParseName([IO.Path]::GetFileName($file))
  if (-not $item) { throw 'Windows does not find a file.' }
  $row = @{}
  foreach ($name in ${Object.values(FIELDS).map(quoted).join(',')}) { $row[$name] = @($item.ExtendedProperty($name) | Where-Object { $_ } | ForEach-Object { [string]$_ }) }
  $row
}
[IO.File]::WriteAllText(${quoted(answer)}, (ConvertTo-Json @($rows) -Depth 4 -Compress))`;
  const { status, stderr } = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' });
  if (status !== 0) { fs.writeFileSync(errors, stderr ?? ''); stop('PowerShell failed; its message is in --out.'); }
  const rows = JSON.parse(fs.readFileSync(answer, 'utf8'));
  for (const file of [list, answer]) fs.rmSync(file);
  if (rows.length !== files.length) stop('Windows did not answer for each file.');
  return rows.map(row => Object.fromEntries(Object.entries(FIELDS).map(([field, name]) => [field, row[name]])));
};

const plain = text => text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').trim();
const setOf = words => [...new Set(words.map(plain).filter(Boolean))].sort();
const piecesOf = words => new Set(words.filter(word => word.includes(',')).flatMap(word => word.split(',').map(plain).filter(piece => piece && piece !== word)));
/**
 * The texts in a file that may be keywords, without the app's reader, whose mistakes this would share. Whatever is not
 * understood is named in `unclear`; then a text that is missing here may still be in the file.
 */
const lookForKeywords = (bytes, shown) => {
  const texts = new Set(), unclear = new Set(), known = new Set(shown);
  const itemsOf = text => [text, ...text.split(';')].map(plain).filter(Boolean);
  const add = text => { for (const item of itemsOf(text)) texts.add(item); };
  /** For places that hold nothing but keywords: what Windows does not show was read from a wrong place, or in a wrong way. */
  const areShown = text => text.split(';').map(plain).filter(Boolean).every(item => known.has(item));
  const decode = (value, set) => { try { return new TextDecoder(set, { fatal: true }).decode(value); } catch { return undefined; } };
  const onlyZeros = value => value.every(byte => !byte);

  const readWindows = value => { // always little endian
    const text = value.length % 2 ? undefined : value.toString('utf16le');
    if (!text?.endsWith('\0')) { unclear.add('Windows tag without an end'); return; }
    for (const item of text.split('\0')) { add(item); if (!areShown(item)) unclear.add('Windows tag with other keywords'); }
  };
  const readIptc = value => {
    let at = 0;
    for (; at + 5 <= value.length && value[at] === 0x1c;) {
      const length = value.readUInt16BE(at + 3), body = value.subarray(at + 5, at + 5 + length), record = value[at + 1], dataset = value[at + 2];
      if (length & 0x8000 || body.length < length) { unclear.add('IPTC with a wrong or long length'); return; }
      if (record === 1 && dataset === 90 && body.toString('latin1') !== '\x1b%G') unclear.add('IPTC with another character set');
      if (record === 2 && dataset === 25) {
        const readings = ['utf-8', 'windows-1250', 'windows-1252', 'iso-8859-2'].map(set => decode(body, set)?.replace(/\0+$/, '')).filter(text => text !== undefined);
        readings.forEach(add);
        if (!readings.some(areShown)) unclear.add('IPTC with other keywords');
      }
      at += 5 + length;
    }
    if (!onlyZeros(value.subarray(at))) unclear.add('IPTC of another form');
  };
  const readXmp = value => {
    const start = value.subarray(0, 4).toString('latin1');
    const set = /^(?:\xff\xfe|[^\0]\0)(?!\0\0)/.test(start) ? 'utf-16le' : /^(?:\xfe\xff|\0[^\0])/.test(start) ? 'utf-16be' : 'utf-8';
    const xml = decode(value, set)?.replace(/\0+$/, '');
    if (!xml || xml.includes('\0') || !xml.includes('RDF')) { unclear.add('XMP in another character set or form'); return; }
    const escaped = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    const markup = xml.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data) => escaped(data ?? ''));
    let tags = 0;
    const values = [], between = markup.replace(/<\/?[^\s<>\/"'=!?]+((?:\s+[^\s<>\/"'=]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*\/?>/g, (_, attributes) => {
      tags++;
      for (const [, double, single] of attributes.matchAll(/=\s*(?:"([^"]*)"|'([^']*)')/g)) values.push(double ?? single);
      return '<';
    }).split('<');
    // Every tag left one '<'; more of them belong to something that was not understood.
    if (between.length - 1 !== tags) unclear.add('XMP with damaged tags');
    const names = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    for (const text of [...values, ...between]) add(text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));|&/gi, (all, decimal, hex, name) => {
      const code = decimal ? Number(decimal) : hex ? parseInt(hex, 16) : undefined;
      if (code <= 0x10ffff) return String.fromCodePoint(code);
      if (!Object.hasOwn(names, name ?? '')) unclear.add('XMP with unknown entities');
      return names[name] ?? all;
    }));
  };
  const readPhotoshop = value => {
    let at = 0;
    while (at + 12 <= value.length && value.toString('latin1', at, at + 4) === '8BIM') {
      const name = value[at + 6] + 1, start = at + 6 + name + name % 2 + 4;
      const length = start <= value.length ? value.readUInt32BE(start - 4) : Infinity;
      if (start + length > value.length) { unclear.add('Photoshop part with a wrong length'); return; }
      const id = value.readUInt16BE(at + 4), body = value.subarray(start, start + length);
      if (id === 0x0404) readIptc(body);
      if (id === 0x0424) readXmp(body);
      at = start + length + length % 2;
    }
    if (!onlyZeros(value.subarray(at))) unclear.add('Photoshop part of another form');
  };

  const places = new Map([[0x9c9e, readWindows], [700, readXmp], [33723, readIptc], [34377, readPhotoshop]]), sizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
  const little = bytes[0] === 0x49, number = (at, length) => little ? bytes.readUIntLE(at, length) : bytes.readUIntBE(at, length);
  try {
    if (!['II*\0', 'MM\0*'].includes(bytes.toString('latin1', 0, 4))) unclear.add('no TIFF');
    else for (let at = number(4, 4), seen = new Set(); at; ) { // every page
      if (seen.has(at)) { unclear.add('directories in a circle'); break; }
      seen.add(at);
      const end = at + 2 + number(at, 2) * 12;
      for (let entry = at + 2; entry < end; entry += 12) {
        const read = places.get(number(entry, 2));
        if (!read) continue;
        const length = (sizes[number(entry + 2, 2)] ?? 0) * number(entry + 4, 4), from = length > 4 ? number(entry + 8, 4) : entry + 8;
        if (!length || from + length > bytes.length) unclear.add('a value outside the file or of no known type');
        else read(bytes.subarray(from, from + length));
      }
      at = number(end, 4);
    }
  } catch { unclear.add('damaged directories'); }
  return { texts, unclear: [...unclear] };
};
/** Both sides as lists; the app's keywords stay as they were returned, as splitting and cleaning them is the reader's work. */
const compareFields = (read, shown, bytes) => {
  const words = setOf(shown.keywords), pieces = piecesOf(words), candidates = words.filter(word => pieces.has(word));
  const { texts, unclear } = words.length ? lookForKeywords(bytes, words) : { texts: new Set(), unclear: [] };
  // Without XMP Windows shows such a keyword only in pieces; an app that did the same would seem right.
  if ([...texts].some(text => !words.includes(text) && piecesOf([text]).size && [...piecesOf([text])].every(piece => words.includes(piece)))) unclear.push('a keyword that Windows shows only in pieces');
  else if (!words.some(word => word.includes(','))) unclear.length = 0; // nothing to leave out
  const missing = candidates.filter(word => !texts.has(word));
  const wholeFound = piece => words.some(word => texts.has(word) && piecesOf([word]).has(piece));
  const excused = missing.filter(word => !unclear.length && wholeFound(word)), untold = missing.filter(word => !excused.includes(word));
  const unclean = new Set(read.keywords).size < read.keywords.length || read.keywords.some(word => !word || word !== word.trim());
  const fields = Object.fromEntries(Object.keys(FIELDS).map(field => {
    const [ours, theirs] = field === 'keywords' ? [[...read.keywords].sort(), words.filter(word => !excused.includes(word))]
      : field === 'author' ? [[read.author ?? ''], shown.author].map(values => setOf(values.flatMap(value => value.split(';'))))
        : [[read[field] ?? ''], [shown[field].join('; ')]].map(values => values.map(plain).filter(Boolean));
    const suspect = field === 'keywords' && (unclean || unclear.length > 0 || untold.length > 0), equal = !suspect && JSON.stringify(ours) === JSON.stringify(theirs);
    return [field, { result: suspect ? 'different' : equal ? ours.length ? 'same' : 'empty' : !theirs.length ? 'only the app' : !ours.length ? 'only Windows' : 'different', ...(equal ? {} : { ours, theirs }) }];
  }));
  const ownPieces = piecesOf(read.keywords);
  return { fields, excused, untold, unclear: untold.length && !unclear.length ? ['the whole keyword not found'] : unclear, appPieces: read.keywords.filter(word => ownPieces.has(plain(word))) };
};

const { build } = await import('esbuild');
const { outputFiles: [{ text: code }] } = await build({ bundle: true, write: false, platform: 'node', format: 'esm', stdin: {
  contents: "export { readFileMetadata } from './utils/fileMetadata'; export { parseCommentDate } from './utils/photoCommentDates';", resolveDir: root,
} });
const { readFileMetadata, parseCommentDate } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const sample = chooseSample();
if (!sample.length) stop('There are no pictures to compare.');
const chosenFor = number => sample.slice(Math.floor((number - 1) * sample.length / parts), Math.floor(number * sample.length / parts));
/** Results made with other code, other files or an older state of them do not count. */
const hashOf = number => createHash('sha256').update(JSON.stringify([code, ownCode, chosenFor(number).map(({ file }) => [file, stateOf(file)])])).digest('hex');

const checkPart = number => {
  fs.rmSync(partFile(number), { force: true });
  const since = performance.now(), chosen = chosenFor(number), hash = hashOf(number);
  const before = chosen.map(({ file }) => stateOf(file)), shown = askWindows(chosen.map(({ file }) => file), number);
  const results = chosen.map(({ year, file }, index) => {
    let bytes;
    try { bytes = fs.readFileSync(file); } catch (error) { return { year, file, error: error.code ?? error.name }; }
    const read = readFileMetadata(bytes);
    return { year, file, ...compareFields(read, shown[index], bytes), comment: read.comment, commentSource: read.commentSource, date: read.comment && parseCommentDate(read.comment) };
  });
  const changed = chosen.filter(({ file }, index) => stateOf(file) !== before[index]).length;
  writeJson(partFile(number), { hash, changed, results });
  console.log(`Part ${number}/${parts}: ${chosen.length} files, ${((performance.now() - since) / 1000).toFixed(0)} s, ${changed} changed meanwhile`);
};

/** Undefined for a part that did not run, that another process is still writing, or whose results are out of date. */
const partResult = number => {
  try {
    const result = JSON.parse(fs.readFileSync(partFile(number), 'utf8'));
    return result.hash === hashOf(number) ? result : undefined;
  } catch { return undefined; }
};
const sum = () => {
  const done = Array.from({ length: parts }, (_, at) => partResult(at + 1)).filter(Boolean), all = done.flatMap(result => result.results);
  const results = all.filter(({ error }) => !error), errors = all.length - results.length, changed = done.reduce((sum, result) => sum + result.changed, 0), count = test => results.filter(test).length;
  console.log(`\n${done.length} of ${parts} parts, ${all.length} of ${sample.length} files, ${errors} could not be read, ${changed} changed`);
  const kinds = ['same', 'empty', 'different', 'only Windows', 'only the app'];
  console.table(Object.fromEntries(Object.keys(FIELDS).map(field => [field, Object.fromEntries(kinds.map(kind => [kind, count(({ fields }) => fields[field].result === kind)]))])));
  const words = field => results.reduce((sum, result) => sum + result[field].length, 0);
  console.log(`Pieces of keywords with a comma that only Windows makes: ${words('excused')} in ${count(({ excused }) => excused.length)} files`);
  console.log(`The app's keywords that are a piece of another one: ${words('appPieces')} in ${count(({ appPieces }) => appPieces.length)} files`);
  console.log(`Files with such keywords about which the look at the file cannot tell: ${count(({ unclear }) => unclear.length)}, with ${words('untold')} pieces not left out`);
  for (const kind of new Set(results.flatMap(({ unclear }) => unclear))) console.log(`  ${kind}: ${count(({ unclear }) => unclear.includes(kind))} files`);
  const sure = results.filter(({ date }) => date && !date.unsure), off = sure.filter(({ year, date }) => isYear(year) && date.date.slice(0, 4) !== year);
  console.log(`Comments: ${count(({ comment }) => comment)}, of them ${count(({ commentSource }) => commentSource)} from ImageDescription; none: ${count(({ comment }) => !comment)}`);
  console.log(`Dates: ${sure.length} sure, ${count(({ date }) => date?.unsure)} unsure, ${count(({ comment, date }) => comment && !date)} comments without; ${off.length} sure ones are not of the folder's year${off.length > MOST_LINES ? `, the list has only the first ${MOST_LINES}` : ''}`);
  const line = ({ year, file, date, comment }) => [year, date.date, path.relative(folder, file), JSON.stringify(comment)].join('\t');
  fs.writeFileSync(own('other-year.txt'), off.slice(0, MOST_LINES).map(line).join('\n'));
  writeJson(own('differences.json'), results.flatMap(({ file, fields }) => Object.entries(fields).filter(([, { ours }]) => ours).map(([field, values]) => ({ file, field, ...values }))));
  writeJson(own('pieces.json'), results.filter(({ excused, unclear, appPieces }) => excused.length || unclear.length || appPieces.length).map(({ file, excused, untold, unclear, appPieces }) => ({ file, excused, untold, unclear, appPieces })));
  const wrong = results.reduce((sum, { fields }) => sum + Object.values(fields).filter(({ result }) => result === 'different' || result === 'only Windows').length, 0);
  const reasons = [[parts - done.length, 'parts missing or out of date'], [errors, 'files not read'], [changed, 'files changed'], [wrong, 'differences, listed in --out']].filter(([number]) => number);
  console.log(reasons.length ? `NOT PASS: ${reasons.map(([number, what]) => `${number} ${what}`).join('; ')}` : 'PASS');
  process.exitCode = reasons.length ? 1 : 0;
};

for (const number of option('--part') === undefined ? Array.from({ length: parts }, (_, at) => at + 1) : [part]) checkPart(number);
sum();
