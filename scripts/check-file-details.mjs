#!/usr/bin/env node
// Compares what the app reads from the scans' files with what Windows shows, and the dates in the comments with the
// folders' years. Only reads the scans. Prints numbers only; the texts go to --out, which has to be outside the repository.
//
//   node scripts/check-file-details.mjs --folder <folder with a folder for each year> --out <folder> [--sample 300] [--part 1/6] [--others]
//
// Without --part all six parts run, one after another. Every run ends with the sum of the parts found in --out.
// --others takes the folders that are not named with a year.
//
// Equal to the comparison: line ends of any kind, spaces and empty lines at the ends of a text, and spaces at the end
// of a line. Keywords and authors are compared as sets, as Windows has its own order and leaves out repeated ones.
// A keyword with a comma Windows shows whole and once more in pieces that the file does not hold; those pieces are left
// out, and their files counted.
// A text that only the app finds is counted apart: Windows does not show every field.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIELDS = { title: 'System.Title', comment: 'System.Comment', keywords: 'System.Keywords', author: 'System.Author', subject: 'System.Subject' };
const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2), option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const stop = message => { console.error(message); process.exit(1); };
const inside = (file, folder) => { const way = path.relative(fs.realpathSync(folder), file); return !way.startsWith('..') && !path.isAbsolute(way); };

const folder = option('--folder'), out = option('--out'), size = Number(option('--sample') ?? 300), others = args.includes('--others');
if (!folder || !fs.existsSync(folder) || !out || !Number.isInteger(size) || size < 1) stop('Pass --folder <scans> and --out <folder outside the repository> [--sample 300] [--part 1/6] [--others].');
// Checked before the folder is made; a part of the path that exists already may be a link.
let existing = path.resolve(out);
while (!fs.existsSync(existing)) existing = path.dirname(existing);
const target = path.join(fs.realpathSync(existing), path.relative(existing, path.resolve(out)));
if (inside(target, root) || inside(target, folder)) stop('--out has to be outside the repository and outside the scans.');
const [part, parts] = (option('--part') ?? '0/6').split('/').map(Number);
if (!(parts >= 1 && part >= 0 && part <= parts)) stop('--part is a number of parts, such as 1/6.');
fs.mkdirSync(target, { recursive: true });

const isYear = name => /^\d{4}$/.test(name), partFile = number => path.join(target, `${others ? 'others' : 'years'}-${size}-part-${number}-of-${parts}.json`);

/** The same files each time: the folders take turns until the sample is full, and each gives files evenly spread over it. */
const chooseSample = () => {
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const years = fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory() && isYear(entry.name) !== others).map(({ name }) => ({
    year: name, taken: 0,
    files: fs.readdirSync(path.join(folder, name), { recursive: true }).filter(file => /\.(tiff?|jpe?g|png|webp)$/i.test(file)).sort(compare).map(file => path.join(folder, name, file)),
  })).sort((a, b) => compare(a.year, b.year));
  for (let left = size, before = 0; left && left !== before;) {
    before = left;
    for (const entry of years) if (left && entry.taken < entry.files.length) { entry.taken++; left--; }
  }
  console.log(`${years.length} folders ${others ? 'without' : 'with'} a year, with ${years.reduce((sum, { files }) => sum + files.length, 0)} pictures; ${years.filter(({ taken }) => taken).length} folders take part`);
  return years.flatMap(({ year, taken, files }) => Array.from({ length: taken }, (_, at) => ({ year, file: files[Math.floor((at + 0.5) * files.length / taken)] })));
};
const stateOf = file => { const { size, mtimeNs } = fs.statSync(file, { bigint: true }); return `${size} ${mtimeNs}`; };

/** What Windows shows, for each file a value for each field. */
const askWindows = files => {
  const list = path.join(target, 'ask.json'), answer = path.join(target, 'answer.json');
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
  if (status) stop(`PowerShell failed: ${stderr}`);
  const rows = JSON.parse(fs.readFileSync(answer, 'utf8'));
  for (const file of [list, answer]) fs.rmSync(file);
  if (rows.length !== files.length) stop('Windows did not answer for each file.');
  return rows.map(row => Object.fromEntries(Object.entries(FIELDS).map(([field, name]) => [field, row[name]])));
};

const plain = text => text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').trim();
const wordsOf = values => [...new Set(values.flatMap(value => value.split(';')).map(plain).filter(Boolean))];
const comparable = (field, values) => field === 'keywords' || field === 'author'
  ? wordsOf(values).sort().join(';') : plain(values.join('; '));
const withoutPieces = (shown, read) => {
  const words = wordsOf(shown), pieces = words.filter(word => word.includes(',')).flatMap(word => word.split(',').map(plain)), known = wordsOf(read);
  return words.filter(word => known.includes(word) || !pieces.includes(word));
};

const checkPart = async (sample, number) => {
  const { build } = await import('esbuild');
  const { outputFiles: [{ text: code }] } = await build({ bundle: true, write: false, platform: 'node', format: 'esm', stdin: {
    contents: "export { readFileMetadata } from './utils/fileMetadata'; export { parseCommentDate } from './utils/photoCommentDates';", resolveDir: root,
  } });
  const { readFileMetadata, parseCommentDate } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const since = performance.now(), chosen = sample.slice(Math.floor((number - 1) * sample.length / parts), Math.floor(number * sample.length / parts));
  const before = chosen.map(({ file }) => stateOf(file)), shown = askWindows(chosen.map(({ file }) => file));
  const results = chosen.map(({ year, file }, index) => {
    const read = readFileMetadata(fs.readFileSync(file)), fields = {}, windows = { ...shown[index], keywords: withoutPieces(shown[index].keywords, read.keywords) };
    for (const field of Object.keys(FIELDS)) {
      const ours = comparable(field, [read[field] ?? []].flat()), theirs = comparable(field, windows[field]);
      fields[field] = { result: ours === theirs ? ours ? 'same' : 'empty' : !theirs ? 'only the app' : !ours ? 'only Windows' : 'different', ...(ours === theirs ? {} : { ours, theirs }) };
    }
    const date = read.comment && parseCommentDate(read.comment);
    return { year, file, fields, inPieces: windows.keywords.length < wordsOf(shown[index].keywords).length, comment: read.comment, commentSource: read.commentSource, date };
  });
  const changed = chosen.filter(({ file }, index) => stateOf(file) !== before[index]).length;
  fs.writeFileSync(partFile(number), JSON.stringify({ changed, results }, null, 1));
  console.log(`Part ${number}/${parts}: ${chosen.length} files, ${((performance.now() - since) / 1000).toFixed(0)} s, ${changed} changed meanwhile`);
};

const sum = () => {
  const done = Array.from({ length: parts }, (_, at) => partFile(at + 1)).filter(file => fs.existsSync(file))
    .map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
  const results = done.flatMap(result => result.results), count = test => results.filter(test).length;
  console.log(`\n${done.length} of ${parts} parts, ${results.length} files, ${done.reduce((all, { changed }) => all + changed, 0)} changed`);
  const kinds = ['same', 'empty', 'different', 'only Windows', 'only the app'];
  console.table(Object.fromEntries(Object.keys(FIELDS).map(field => [field, Object.fromEntries(kinds.map(kind => [kind, count(({ fields }) => fields[field].result === kind)]))])));
  console.log(`Keywords with a comma that Windows also shows in pieces: ${count(({ inPieces }) => inPieces)} files`);
  const sure = results.filter(({ date }) => date && !date.unsure), off = sure.filter(({ year, date }) => isYear(year) && date.date.slice(0, 4) !== year);
  console.log(`Comments: ${count(({ comment }) => comment)}, of them ${count(({ commentSource }) => commentSource)} from ImageDescription; none: ${count(({ comment }) => !comment)}`);
  console.log(`Dates: ${sure.length} sure, ${count(({ date }) => date?.unsure)} unsure, ${count(({ comment, date }) => comment && !date)} comments without; ${off.length} sure ones are not of the folder's year`);
  const line = ({ year, file, date, comment }) => [year, date.date, path.relative(folder, file), JSON.stringify(comment)].join('\t');
  fs.writeFileSync(path.join(target, `${others ? 'others' : 'years'}-other-year.txt`), off.slice(0, 100).map(line).join('\n'));
  fs.writeFileSync(path.join(target, `${others ? 'others' : 'years'}-differences.json`), JSON.stringify(results.flatMap(({ file, fields }) => Object.entries(fields)
    .filter(([, { ours }]) => ours !== undefined).map(([field, values]) => ({ file, field, ...values }))), null, 1));
};

const sample = chooseSample();
for (const number of part ? [part] : Array.from({ length: parts }, (_, at) => at + 1)) await checkPart(sample, number);
sum();
