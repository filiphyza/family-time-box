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
//   file, without the app's reader, does not find it as a keyword of its own.
// A text that only the app finds is counted apart: Windows does not show every field.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIELDS = { title: 'System.Title', comment: 'System.Comment', keywords: 'System.Keywords', author: 'System.Author', subject: 'System.Subject' };
const MOST_LINES = 100;
const root = fileURLToPath(new URL('..', import.meta.url));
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
  const filesIn = (at, recursive) => fs.readdirSync(at, { recursive, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.relative(at, path.join(entry.parentPath, entry.name)));
  const all = fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => ({ year: name, taken: 0, found: filesIn(path.join(folder, name), true) }))
    .map(entry => ({ ...entry, files: entry.found.filter(isPicture).sort(compare).map(file => path.join(folder, entry.year, file)) })).sort((a, b) => compare(a.year, b.year));
  const used = all.filter(({ year }) => isYear(year) !== others), unused = all.filter(({ year }) => isYear(year) === others), loose = filesIn(folder, false);
  const pictures = list => list.reduce((sum, { files }) => sum + files.length, 0);
  for (let left = Number(size), before = 0; left && left !== before;) {
    before = left;
    for (const entry of used) if (left && entry.taken < entry.files.length) { entry.taken++; left--; }
  }
  console.log(`${used.length} folders ${others ? 'without' : 'with'} a year, with ${pictures(used)} pictures; ${used.filter(({ taken }) => taken).length} folders take part`);
  console.log(`Left out: ${pictures(unused)} pictures in ${unused.length} folders ${others ? 'with' : 'without'} a year, ${loose.filter(isPicture).length} directly in the scan folder, ${[...loose, ...all.flatMap(({ found }) => found)].filter(file => !isPicture(file)).length} files of other kinds`);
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

/** Whether a keyword stands in the file on its own. Without the app's reader, whose mistakes it would share; true when it cannot tell. */
const keywordFinder = bytes => { try { return findKeywords(bytes); } catch { return () => true; } }; // offsets outside a damaged file
const findKeywords = bytes => {
  const little = bytes[0] === 0x49, number = (at, length) => little ? bytes.readUIntLE(at, length) : bytes.readUIntBE(at, length);
  if (!['II*\0', 'MM\0*'].includes(bytes.toString('latin1', 0, 4))) return () => true;
  const items = new Set(), start = number(4, 4);
  for (let at = start + 2; at < start + 2 + number(start, 2) * 12; at += 12) if (number(at, 2) === 0x9c9e) { // Windows' keywords, always little endian
    const length = number(at + 4, 4), from = length > 4 ? number(at + 8, 4) : at + 8;
    for (const item of bytes.toString('utf16le', from, from + length).split(/[;\0]/)) items.add(item.trim());
  }
  for (let at = -1; (at = bytes.indexOf('\x1c\x02\x19', at + 1, 'latin1')) >= 0 && at + 5 <= bytes.length;) { // IPTC keywords
    const value = bytes.subarray(at + 5, at + 5 + bytes.readUInt16BE(at + 3));
    for (const set of ['utf-8', 'windows-1250']) items.add(new TextDecoder(set).decode(value).replace(/\0+$/, '').trim());
  }
  const isSpace = byte => byte === 0x20 || byte >= 9 && byte <= 13;
  const inXmp = text => { // <rdf:li>, whatever its prefix
    for (let at = -1; (at = bytes.indexOf(text, at + 1, 'utf8')) >= 0;) {
      let before = at - 1, after = at + Buffer.byteLength(text);
      while (isSpace(bytes[before])) before--;
      while (isSpace(bytes[after])) after++;
      if ('>['.includes(String.fromCharCode(bytes[before])) && '<]'.includes(String.fromCharCode(bytes[after]))) return true;
    }
    return false;
  };
  const escaped = word => word.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return word => items.has(word) || [word, escaped(word), escaped(word).replaceAll('"', '&quot;').replaceAll("'", '&apos;')].some(inXmp);
};

const plain = text => text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').trim();
const setOf = words => [...new Set(words.map(plain).filter(Boolean))].sort();
const piecesOf = words => new Set(words.filter(word => word.includes(',')).flatMap(word => word.split(',').map(plain).filter(piece => piece && piece !== word)));
/** Both sides as lists; the app's keywords stay as they were returned, as splitting and cleaning them is the reader's work. */
const compareFields = (read, shown, bytes) => {
  const words = setOf(shown.keywords), pieces = piecesOf(words), candidates = words.filter(word => pieces.has(word));
  const standsAlone = candidates.length ? keywordFinder(bytes) : undefined, excused = candidates.filter(word => !standsAlone(word));
  const fields = Object.fromEntries(Object.keys(FIELDS).map(field => {
    const [ours, theirs] = field === 'keywords' ? [[...read.keywords].sort(), words.filter(word => !excused.includes(word))]
      : field === 'author' ? [[read.author ?? ''], shown.author].map(values => setOf(values.flatMap(value => value.split(';'))))
        : [[read[field] ?? ''], [shown[field].join('; ')]].map(values => values.map(plain).filter(Boolean));
    const equal = JSON.stringify(ours) === JSON.stringify(theirs);
    return [field, { result: equal ? ours.length ? 'same' : 'empty' : !theirs.length ? 'only the app' : !ours.length ? 'only Windows' : 'different', ...(equal ? {} : { ours, theirs }) }];
  }));
  const ownPieces = piecesOf(read.keywords);
  return { fields, excused, appPieces: read.keywords.filter(word => ownPieces.has(plain(word))) };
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
const hashOf = number => createHash('sha256').update(JSON.stringify([code, fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'), chosenFor(number).map(({ file }) => [file, stateOf(file)])])).digest('hex');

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
  const sure = results.filter(({ date }) => date && !date.unsure), off = sure.filter(({ year, date }) => isYear(year) && date.date.slice(0, 4) !== year);
  console.log(`Comments: ${count(({ comment }) => comment)}, of them ${count(({ commentSource }) => commentSource)} from ImageDescription; none: ${count(({ comment }) => !comment)}`);
  console.log(`Dates: ${sure.length} sure, ${count(({ date }) => date?.unsure)} unsure, ${count(({ comment, date }) => comment && !date)} comments without; ${off.length} sure ones are not of the folder's year${off.length > MOST_LINES ? `, the list has only the first ${MOST_LINES}` : ''}`);
  const line = ({ year, file, date, comment }) => [year, date.date, path.relative(folder, file), JSON.stringify(comment)].join('\t');
  fs.writeFileSync(own('other-year.txt'), off.slice(0, MOST_LINES).map(line).join('\n'));
  writeJson(own('differences.json'), results.flatMap(({ file, fields }) => Object.entries(fields).filter(([, { ours }]) => ours).map(([field, values]) => ({ file, field, ...values }))));
  writeJson(own('pieces.json'), results.filter(({ excused, appPieces }) => excused.length || appPieces.length).map(({ file, excused, appPieces }) => ({ file, excused, appPieces })));
  const wrong = results.reduce((sum, { fields }) => sum + Object.values(fields).filter(({ result }) => result === 'different' || result === 'only Windows').length, 0);
  const reasons = [[parts - done.length, 'parts missing or out of date'], [errors, 'files not read'], [changed, 'files changed'], [wrong, 'differences, listed in --out']].filter(([number]) => number);
  console.log(reasons.length ? `NOT PASS: ${reasons.map(([number, what]) => `${number} ${what}`).join('; ')}` : 'PASS');
  process.exitCode = reasons.length ? 1 : 0;
};

for (const number of option('--part') === undefined ? Array.from({ length: parts }, (_, at) => at + 1) : [part]) checkPart(number);
sum();
