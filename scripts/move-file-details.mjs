#!/usr/bin/env node
// One-off: moves what the scans' files say out of the internal notes into the file details (utils/fileDetailsMove.ts has the rules).
//
//   node scripts/move-file-details.mjs --key <service-account.json> --folder <folder that the paths in the notes start in> --report <file.json> [--part 1/6] [--new] [--family-titles]
//   node scripts/move-file-details.mjs --key <service-account.json> --report <file.json> --apply [--first 20]
//   node scripts/move-file-details.mjs --key <service-account.json> --restore <backup.json>
//
// The first form only reads: the archive and the scans. It writes the whole plan to the report, and beside it a text to look
// at (.txt). Both hold private texts, so they have to be outside every repository; the screen shows only numbers.
// --part does one part, and may be repeated; the last missing part joins them all. The parts are about the archive as the first
// one read it; --new reads it again, and the other parts are then done anew, too.
//
// --family-titles: where the file's title is a paragraph of the notes, title and comment are not marked as added by Claude. The
// report keeps that decision for --apply.
//
// --apply does what the report says, and nothing for a photo that changed since. It first saves all notes and file details next to
// the key. It may be stopped and started again. --first does only the first photos that are ready to move; later runs go on from
// there. --restore undoes it, except where something changed since. The newest backup holds the moves of all runs.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [{ text: code }] } = await build({ bundle: true, write: false, platform: 'node', format: 'esm', stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
  export { entryBytes, entryNumber, readExif } from './utils/exif'; export { readFileMetadata } from './utils/fileMetadata'; export { toFileDetails } from './utils/fileDetails';
  export { hasScan, shownScanId } from './utils/fileSource'; export { sameValue } from './utils/photoChanges'; export { PHOTO_FILES, PHOTO_NOTES } from './utils/privateNotes';
  export { diskPath, editedByHand, markOf, placesNamed, planMove, unaccounted } from './utils/fileDetailsMove';` } });
const { diskPath, editedByHand, entryBytes, entryNumber, hasScan, markOf, PHOTO_FILES, PHOTO_NOTES, placesNamed, planMove, readExif, readFileMetadata, sameValue, shownScanId, toFileDetails, unaccounted }
  = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const REPORT = 'file-details-move-report', PART = 'file-details-move-part', ARCHIVE = 'file-details-move-archive', BACKUP = 'file-details-move-backup';
const SIGNATURE = { changedBy: 'script', changedVia: 'script' }, AT_ONCE = 4, FILES_AT_ONCE = 2, MOST_FAILURES = 10, EXAMPLES = 20, TITLES = 10;
class Refused extends Error {}

/** Calls `work` for each item, a few at a time. */
const each = async (items, atOnce, work) => {
  const queue = [...items.entries()];
  await Promise.all(Array.from({ length: atOnce }, async () => { for (let next; (next = queue.shift());) await work(next[1], next[0]); }));
};
const countBy = values => [...values.reduce((counts, value) => counts.set(value, (counts.get(value) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);

// --- Files on this computer

/** Where a path that may not exist yet really is; a part of it may be a link. */
const realPlace = file => {
  let existing = path.resolve(file);
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  return path.join(fs.realpathSync(existing), path.relative(existing, path.resolve(file)));
};
const inside = (file, folder) => { const way = path.relative(realPlace(folder), realPlace(file)); return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way); };
const checkPrivate = file => {
  for (let folder = path.dirname(realPlace(file)); ; folder = path.dirname(folder)) {
    if (fs.existsSync(path.join(folder, '.git'))) throw new Refused('Reports and backups hold private texts and have to be outside every repository.');
    if (folder === path.dirname(folder)) return;
  }
};
const readJson = (file, kind) => {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Refused(`The ${kind.split('-').pop()} cannot be read.`); }
  if (data?.kind !== kind) throw new Refused(`That file is no ${kind.split('-').pop()} of this script.`);
  return data;
};
/** Complete or not at all, and only once it reads as what was meant. */
const writeJson = (file, data) => {
  const text = JSON.stringify(data, null, 1), temporary = `${file}.${process.pid}.tmp`, handle = fs.openSync(temporary, 'wx');
  try { fs.writeFileSync(handle, text); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  if (fs.readFileSync(temporary, 'utf8') !== text || !sameValue(JSON.parse(text), data)) throw new Error('A file could not be written.');
  fs.renameSync(temporary, file);
};

/** The bytes of a file; of a TIFF only the parts that readFileMetadata looks at, the rest is 0. */
export const readParts = async file => {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat(), bytes = Buffer.alloc(size);
    const fill = async (start, length) => {
      for (let at = start, end = Math.min(size, start + length); at < end;) {
        const { bytesRead } = await handle.read(bytes, at, end - at, at);
        if (!bytesRead) throw new Error('The file ends too early.');
        at += bytesRead;
      }
    };
    await fill(0, 8);
    if (!/^(?:II\*\0|MM\0\*)/.test(bytes.toString('latin1', 0, 4))) { await fill(0, size); return bytes; }
    const u16 = at => at + 2 > size ? 0 : bytes[0] === 0x49 ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
    const directory = async at => { await fill(at, 2); await fill(at + 2, u16(at) * 12 + 4); };
    const values = async (block, entries) => { for (const entry of entries?.values() ?? []) { const { length } = entryBytes(block, entry); if (length > 4 && length <= 1 << 22) await fill(entry.offset, length); } };
    if (size >= 8) await directory(bytes[0] === 0x49 ? bytes.readUInt32LE(4) : bytes.readUInt32BE(4));
    const main = readExif(bytes);
    if (!main) return bytes;
    await values(main, main.main);
    for (const tag of [0x8769, 0x8825]) { const at = entryNumber(main, main.main.get(tag)); if (at) await directory(at); }
    const whole = readExif(bytes);
    await values(whole, whole.exif); await values(whole, whole.gps);
    return bytes;
  } finally { await handle.close(); }
};
/** What the file says, and whether it could be read. */
const lookAt = async file => {
  if (!fs.existsSync(file)) return { file: 'missing', fromFile: {} };
  try {
    const metadata = readFileMetadata(await readParts(file));
    if (metadata.pixels) return { file: 'read', fromFile: JSON.parse(JSON.stringify(toFileDetails(metadata, path.basename(file)))) };
  } catch { /* the same as a damaged one */ }
  return { file: 'unreadable', fromFile: {} };
};

// --- The plan

const readArchive = async (db, project) => {
  const [photos, notes, files] = await Promise.all([db.collection('photos').select('fileName', 'originalRevision', 'otherScans', 'notes').get(), db.collection(PHOTO_NOTES).get(), db.collection(PHOTO_FILES).get()]);
  const records = ({ docs }) => Object.fromEntries(docs.map(doc => [doc.id, doc.data()]));
  return { kind: ARCHIVE, project, readAt: new Date().toISOString(), photos: records(photos), notes: records(notes), files: records(files) };
};
const imageNumber = name => /(img\d+)(?!.*img\d)/i.exec(name ?? '')?.[1].toLowerCase();
const stem = name => path.win32.basename(name ?? '').replace(/\.\w+$/, '').toLowerCase();
/** The scan that every place in the notes names, when there is exactly one. The ends of the names on disk ("-2") are not those of the uploads. */
const scanNamed = (photo, places) => {
  const scans = [{ id: shownScanId(photo), fileName: photo.fileName }, ...photo.otherScans ?? []], numbers = new Set(places.map(place => imageNumber(stem(place)) ?? stem(place)));
  if (numbers.size !== 1) return undefined;
  const [number] = numbers, named = scans.filter(({ fileName }) => (imageNumber(stem(fileName)) ?? stem(fileName)) === number);
  if (named.length === 1) return named[0].id;
  return scans.length === 1 && !imageNumber(photo.fileName) ? scans[0].id : undefined; // a name that has no number tells nothing
};
const planPhoto = async (id, archive, folder, options) => {
  const photo = { ...archive.photos[id], id }, before = archive.notes[id]?.notes, scans = archive.files[id]?.scans ?? {};
  if (typeof before !== 'string') return typeof photo.notes === 'string' && diskPath(photo.notes) ? { id, status: 'skipped', reason: 'the notes are still in the record of the photo' } : { id, status: 'nothing' };
  // After a move only the details name the place; the file may be there or say more by now.
  const [moved, ...more] = placesNamed(before).length ? [] : Object.entries(scans).filter(([name, entry]) => !name.includes('~') && hasScan(photo, name) && entry.path);
  const skipped = reason => ({ id, status: 'skipped', reason, before }), place = diskPath(before) ?? (more.length ? undefined : moved?.[1].path);
  if (!place) return placesNamed(before).length ? skipped('the newest place in the notes cannot be read') : { id, status: 'nothing', before, kept: planMove(before, {}).kept };
  const scanId = moved?.[0] ?? scanNamed(photo, placesNamed(before));
  if (!scanId) return skipped('not certain which scan the file is');
  const file = path.resolve(folder, place.replaceAll('\\', path.sep));
  if (path.isAbsolute(place) || path.win32.isAbsolute(place) || !inside(file, folder)) return skipped('the path leads out of the folder');
  const read = await lookAt(file), byScript = archive.files[id]?.changedVia === 'script';
  // Names with "~" are copies that a join keeps for itself.
  if (!byScript && Object.entries(scans).some(([name, entry]) => !name.includes('~') && editedByHand(entry, name === scanId ? read.fromFile : {}))) return skipped('a person edited the file details');
  const stored = scans[scanId] ?? {}, { notes: after, details, removed, kept } = planMove(before, read.fromFile, stored, options), lost = unaccounted(before, { notes: after, removed });
  const added = Object.fromEntries(Object.entries(details).filter(([field]) => stored[field] === undefined));
  const plan = { id, scanId, place, ...read, scans, before, after, added, removed, kept, unaccounted: lost, ...stored.byClaude ? {} : markOf(before, read.fromFile, details) };
  if (lost.length) return { ...plan, status: 'skipped', reason: 'lines unaccounted for' };
  return { ...plan, status: after === before && !Object.keys(added).length ? 'nothing' : 'move' };
};
/** Whether the rules of today still say what the report says: it may be of an older version, or changed by hand. */
const isSound = ({ scanId, before, after, added, scans, fromFile }, options) => {
  const stored = scans[scanId] ?? {}, plan = planMove(before, fromFile, stored, options);
  return plan.notes === after && sameValue(plan.details, { ...stored, ...added }) && !Object.keys(added).some(field => stored[field] !== undefined) && !unaccounted(before, plan).length;
};

// --- The report

const labelOf = line => /^(?:[–-] )?([^:„(]{1,45}?)(?: \([^()]*\))?:/.exec(line)?.[1].replace(/\d+/g, '#') ?? '(no label)';
const kindOf = ({ before, after, file }) => [...['Metadáta', 'Kontext', 'Nové'].filter(start => new RegExp(`^${start}`, 'm').test(before)), /^Metadáta[^\n]* – /m.test(before) ? 'on one line' : '',
  before === after ? 'no line goes' : /^(?:Metadáta zo súboru|Kontext z archívu|Nové umiestnenie)/m.test(after) ? 'something stays' : 'blocks go', file === 'read' ? '' : file].filter(Boolean).join(', ');
/** Of every kind of photo some, in turns. */
const examplesOf = moves => {
  const kinds = Map.groupBy(moves, kindOf), chosen = [];
  for (let turn = 0; chosen.length < Math.min(EXAMPLES, moves.length); turn++) for (const [kind, photos] of kinds) if (photos[turn] && chosen.length < EXAMPLES) chosen.push([kind, photos[turn]]);
  return chosen;
};
const isMarked = ({ mark }) => mark === 'confirmed' || mark === 'tag only', aboutTitles = photos => photos.filter(({ status, familyTitle, mark }) => status === 'move' && familyTitle && (isMarked({ mark }) || mark === 'title'));
/** Some for the owner to judge, spread over the years. */
const titlesOf = photos => {
  const all = aboutTitles(photos).map(photo => ({ ...photo, year: /[\\/](\d{4})[\\/]/.exec(photo.place)?.[1] ?? '?' })).sort((a, b) => a.year < b.year ? -1 : a.year > b.year ? 1 : 0), count = Math.min(TITLES, all.length);
  return Array.from({ length: count }, (_, at) => all[Math.floor((at + 0.5) * all.length / count)]);
};
const totalsOf = photos => {
  const moves = photos.filter(({ status }) => status === 'move'), marks = mark => moves.filter(photo => photo.mark === mark).length, gone = moves.flatMap(({ removed }) => removed), why = reason => gone.filter(line => line.why === reason).length;
  return [
    `photos: ${photos.length}`, `to move: ${moves.length}, of them with changed notes: ${moves.filter(({ before, after }) => before !== after).length}`, `nothing to do: ${photos.filter(({ status }) => status === 'nothing').length}`,
    ...countBy(photos.filter(({ status }) => status === 'skipped').map(({ reason }) => reason)).map(([reason, count]) => `skipped, ${reason}: ${count}`),
    ...countBy(photos.flatMap(({ file }) => file ? [file] : [])).map(([state, count]) => `files ${state}: ${count}`),
    `lines that go: ${gone.length}, in the details: ${why('in details')}, saying nothing: ${why('says nothing')}`,
    ...countBy(gone.map(({ line }) => labelOf(line))).map(([label, count]) => `  ${label}: ${count}`),
    `lines of these blocks that stay: ${photos.reduce((sum, { kept = [] }) => sum + kept.length, 0)}`,
    `fields to fill: ${countBy(moves.flatMap(({ added }) => Object.keys(added))).map(([field, count]) => `${field} ${count}`).join(', ')}`,
    `marked as added by Claude, confirmed by the notes: ${marks('confirmed')}`, `marked as added by Claude, by the tag only: ${marks('tag only')}`,
    `not marked, the notes quote the comment: ${marks('quoted')}`, `not marked, the title is the family’s: ${marks('title')}`,
    `photos with such a mark whose title is a paragraph of the notes: ${aboutTitles(photos).length}`,
    `lines unaccounted for: ${photos.reduce((sum, { unaccounted: lost = [] }) => sum + lost.length, 0)}`,
  ];
};
const describe = ({ photos, project, readAt }) => {
  const heading = text => `\n\n=== ${text} ===\n`, moves = photos.filter(({ status }) => status === 'move'), files = photos.filter(({ file }) => file && file !== 'read'), skipped = photos.filter(({ status }) => status === 'skipped');
  const kept = Map.groupBy(photos.flatMap(({ id, kept: lines = [] }) => lines.map(line => ({ id, line }))), ({ line }) => labelOf(line));
  return [
    `${project}, read ${readAt}`, ...totalsOf(photos),
    ...examplesOf(moves).flatMap(([kind, { id, before, after, added }], index) => [heading(`Example ${index + 1}: ${id} (${kind})`), '--- notes before', before, '--- notes after', after, '--- file details added', JSON.stringify(added, null, 1)]),
    heading('Titles that are a paragraph of the notes: who wrote them?'), ...titlesOf(photos).map(({ id, year, fromFile, scans, scanId }) => [id, year, scans[scanId]?.title ?? fromFile.title, scans[scanId]?.comment ?? fromFile.comment ?? ''].join('\t')),
    heading(`Files that are missing or cannot be read: ${files.length}`), ...files.map(({ id, file, place }) => `${id}\t${file}\t${place}`),
    heading(`Skipped photos: ${skipped.length}`), ...skipped.map(({ id, reason }) => `${id}\t${reason}`),
    ...[...kept].sort((a, b) => b[1].length - a[1].length).flatMap(([label, lines]) => [heading(`Stays: ${label}, ${lines.length}`), ...lines.map(({ id, line }) => `${id}\t${line}`)]),
  ].join('\n');
};

const report = async ({ db, project, folder, target, part, anew, familyTitles, log }) => {
  const name = target.replace(/\.json$/i, ''), archiveFile = `${name}.archive.json`, [number, count] = part ?? [1, 1], partFile = at => `${name}.part-${at}-of-${count}.json`;
  const old = part && !anew && fs.existsSync(archiveFile) ? readJson(archiveFile, ARCHIVE) : undefined;
  if (old && old.project !== project) throw new Refused('The parts there are of another archive.');
  const archive = old ?? await readArchive(db, project);
  if (part && !old) writeJson(archiveFile, archive);
  const ids = Object.keys(archive.photos).sort(), chosen = ids.slice(Math.floor((number - 1) * ids.length / count), Math.floor(number * ids.length / count)), since = performance.now();
  const seconds = () => `${((performance.now() - since) / 1000).toFixed(0)} s`, photos = [];
  let done = 0;
  await each(chosen, FILES_AT_ONCE, async (id, index) => { photos[index] = await planPhoto(id, archive, folder, { familyTitles }); if (++done % 100 === 0) log(`${done} of ${chosen.length}, ${seconds()}`); });
  const { readAt } = archive;
  let all = photos;
  if (part) {
    writeJson(partFile(number), { kind: PART, project, readAt, folder, familyTitles, photos });
    log(`Part ${number} of ${count}: ${chosen.length} photos, ${seconds()}, archive read ${readAt}`);
    const parts = Array.from({ length: count }, (_, at) => fs.existsSync(partFile(at + 1)) ? readJson(partFile(at + 1), PART) : undefined);
    const missing = parts.flatMap((data, at) => data?.readAt === readAt && data.project === project && data.folder === folder && data.familyTitles === familyTitles ? [] : [at + 1]);
    if (missing.length) { fs.rmSync(target, { force: true }); log(`Parts still to do: ${missing.join(', ')}`); return; } // an older report is not left to be taken for this one
    all = parts.flatMap(data => data.photos);
  }
  const result = { kind: REPORT, project, readAt, folder, familyTitles, photos: all };
  writeJson(target, result);
  fs.writeFileSync(`${name}.txt`, describe(result));
  for (const line of totalsOf(all)) log(line);
  log('Nothing was written to the archive.');
};

// --- Writing

/** Runs `change` in a transaction for each photo. It gets the present records, and gives what to write or why not. `told`: the results, by photo. */
const changeEach = async ({ db, log, told }, items, change) => {
  const errors = new Set();
  let stopping = false, failed = 0, done = 0, changed = 0;
  const stop = () => { stopping = true; log('Stopping after the photos that are under way.'); };
  process.once('SIGINT', stop);
  try {
    await each(items, AT_ONCE, async item => {
      if (stopping || failed >= MOST_FAILURES) return;
      try {
        let result;
        await db.runTransaction(async transaction => {
          const [photoRef, notesRef, filesRef] = ['photos', PHOTO_NOTES, PHOTO_FILES].map(name => db.collection(name).doc(item.id));
          const [photo, notes, files] = (await Promise.all([photoRef, notesRef, filesRef].map(ref => transaction.get(ref)))).map(snapshot => snapshot.data());
          const { notes: text, scans, ...rest } = change(item, { photo: photo && { ...photo, id: item.id }, notes: notes?.notes, scans: files?.scans ?? {} });
          result = rest.result;
          // Both in one step, so a line is never in neither place.
          if (text !== undefined) transaction.set(notesRef, { ...notes, notes: text, ...SIGNATURE });
          if (scans) transaction.set(filesRef, { ...files, scans, ...SIGNATURE });
        });
        changed++;
        told.set(item.id, [...told.get(item.id) ?? [], result]);
      } catch (error) { failed++; errors.add(error.code ?? error.name); } // its message may hold a photo's id
      if (++done % 100 === 0) log(`${done} of ${items.length}`);
    });
  } finally { process.off('SIGINT', stop); }
  const left = items.length - changed;
  if (left) log(`not done: ${left}, of them failed: ${failed}${errors.size ? ` (${[...errors].join(', ')})` : ''}. Run the same command again.`);
  return left ? 1 : 0;
};
const tell = (log, results) => { for (const [result, count] of countBy(results)) log(`${result}: ${count}`); };
const holds = (entry, fields) => Object.entries(fields).every(([field, value]) => sameValue(entry?.[field], value));

const checksum = ({ checksum: _own, ...data }) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
/** A cut or changed backup would put back only a part, or something wrong. */
const readBackup = file => {
  const data = readJson(file, BACKUP), text = value => typeof value === 'string', group = value => Boolean(value) && typeof value === 'object';
  if (!Array.isArray(data.moves) || data.count !== data.moves.length || data.checksum !== checksum(data)
    || !data.moves.every(({ id, scanId, before, after, stored, added }) => [id, scanId, before, after].every(text) && group(added) && (stored === null || group(stored)))) throw new Refused('The backup is not whole. Nothing was changed.');
  return data;
};
const isMoved = ({ scanId, after, added }, notes, scans) => notes === after && holds(scans[scanId], added);
/** The moves of earlier runs, oldest first, and then these: a photo may be moved again after a new report. */
const withEarlier = (folder, project, moves) => {
  // The name of another project can begin with this one's, so the time has to follow.
  const start = `file-details-backup-${project}-`, names = fs.readdirSync(folder).filter(file => file.startsWith(start) && /^\d{4}-\d\d-\d\dT.*\.json$/.test(file.slice(start.length))).sort();
  const earlier = names.flatMap(name => {
    try { const data = readBackup(path.join(folder, name)); return data.project === project ? data.moves : []; }
    catch (error) { if (error instanceof Refused) throw new Refused(`An earlier backup is damaged: ${name}. Nothing was changed.`); throw error; }
  }), own = new Set(moves.map(move => JSON.stringify(move)));
  return [...new Map(earlier.map(move => [JSON.stringify(move), move])).entries()].flatMap(([text, move]) => own.has(text) ? [] : [move]).concat(moves);
};

const apply = async ({ db, project, target, keyFile, first, log }) => {
  const data = readJson(target, REPORT);
  if (data.project !== project) throw new Refused('The report is of another archive.');
  const all = data.photos.filter(({ status }) => status === 'move');
  if (!all.every(photo => isSound(photo, { familyTitles: data.familyTitles }))) throw new Refused('The report does not say what the script would do now. Make a new one.');
  if (!all.length) { log('Nothing to move.'); return 0; }
  const { notes, files } = await readArchive(db, project), scansOf = id => files[id]?.scans ?? {};
  const ready = all.filter(move => !isMoved(move, notes[move.id]?.notes, scansOf(move.id)) && notes[move.id]?.notes === move.before && sameValue(scansOf(move.id), move.scans)), moves = first ? ready.slice(0, first) : all;
  if (!moves.length) { log('Nothing left to move.'); return 0; }
  const at = new Date().toISOString(), folder = path.dirname(path.resolve(keyFile)), backup = path.join(folder, `file-details-backup-${project}-${at.replace(/[:.]/g, '-')}.json`);
  const saved = withEarlier(folder, project, all.map(({ id, scanId, before, after, scans, added }) => ({ id, scanId, before, after, stored: scans[scanId] ?? null, added })));
  const content = JSON.parse(JSON.stringify({ kind: BACKUP, project, at, notes, files, count: saved.length, moves: saved }));
  writeJson(backup, { ...content, checksum: checksum(content) });
  readBackup(backup);
  log(`All notes and file details saved to ${backup}`);
  if (first) log(`still to move: ${ready.length - moves.length}`);
  const told = new Map(), failure = await changeEach({ db, log, told }, moves, ({ scanId, before, after, scans: planned, added }, { photo, notes: present, scans }) => {
    if (!photo) return { result: 'left alone, the photo is gone' };
    if (!hasScan(photo, scanId)) return { result: 'left alone, the scan is gone' };
    if (isMoved({ scanId, after, added }, present, scans)) return { result: 'already moved' };
    if (present !== before) return { result: 'left alone, the notes changed since the report' };
    if (!sameValue(scans, planned)) return { result: 'left alone, the file details changed since the report' };
    return { result: 'moved', ...(after === before ? {} : { notes: after }), ...(Object.keys(added).length ? { scans: { ...scans, [scanId]: { ...scans[scanId], ...added } } } : {}) };
  });
  tell(log, [...told.values()].flat());
  return failure;
};

/** One result for a photo that was moved more than once; `results`: the newest move first. */
const outcomeOf = results => {
  // As before the oldest move is as before all of them.
  if (results.at(-1) === 'already as before' && !results.includes('put back')) return 'already as before';
  const [first = 'already as before', ...more] = [...new Set(results.filter(result => result !== 'already as before'))], left = [first, ...more].find(result => result.startsWith('left alone'));
  if (!more.length) return first;
  return left ? `put back only in part: ${left}` : [first, ...more].find(result => result !== 'put back');
};
const restore = async ({ db, project, backup, log }) => {
  const data = readBackup(backup);
  if (data.project !== project) throw new Refused('The backup is of another archive.');
  const undo = ({ scanId, before, after, stored, added }, { photo, notes, scans }) => {
    if (!photo) return { result: 'left alone, the photo is gone' };
    const entry = scans[scanId], filled = Object.keys(added).length > 0, own = sameValue(entry ?? {}, { ...stored, ...added });
    // Without the old notes the details have to stay: they are the only place left for what was moved.
    if (notes !== after) return { result: notes === before && sameValue(entry ?? null, stored) ? 'already as before' : 'left alone, the notes changed since the move' };
    if (before === after && (!own || !filled)) return { result: sameValue(entry ?? null, stored) ? 'already as before' : 'left alone, the file details changed since the move' };
    // Somebody undid it, or it was never made: the notes are like that for another reason.
    if (filled && sameValue(entry ?? {}, stored ?? {})) return { result: 'left alone, the move is not in place any more' };
    const { [scanId]: _entry, ...others } = scans;
    return { result: own ? 'put back' : 'notes put back, the file details changed since the move and stay', ...(before === after ? {} : { notes: before }), ...(own && filled ? { scans: stored ? { ...scans, [scanId]: stored } : others } : {}) };
  };
  // The newest move of each photo first, then the one before it.
  const rounds = [...Map.groupBy(data.moves, ({ id }) => id).values()].flatMap(moves => moves.reverse().map((move, round) => ({ move, round })));
  const told = new Map();
  let failure = 0;
  for (let round = 0, now; !failure && (now = rounds.filter(item => item.round === round)).length; round++) failure = await changeEach({ db, log, told }, now.map(({ move }) => move), undo);
  tell(log, [...told.values()].map(outcomeOf));
  return failure;
};

const optionsOf = args => {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const name = args[index].replace(/^--/, '');
    if (['apply', 'new', 'family-titles'].includes(name) && args[index] !== name) options[name] = true;
    else if (['key', 'folder', 'report', 'restore', 'part', 'first'].includes(name) && args[index] !== name && args[index + 1] && !args[index + 1].startsWith('--')) options[name] = args[++index];
    else throw new Refused(`What is ${args[index]}? The first lines of the script show how to call it.`);
  }
  return options;
};
export const run = async (args, { connect, log = console.log }) => {
  try {
    const { key, folder, report: target, restore: backup, part: partText, new: anew, 'family-titles': familyTitles, first, ...options } = optionsOf(args);
    if (!key || !fs.existsSync(key)) throw new Refused('Pass --key <service-account.json> (Firebase console > Project settings > Service accounts).');
    let account;
    try { account = JSON.parse(fs.readFileSync(key, 'utf8')); } catch { throw new Refused('The key cannot be read.'); }
    const project = account.project_id;
    if (!project) throw new Refused('The key names no project.');
    if (backup) {
      if (target || folder || partText || anew || familyTitles || first || options.apply) throw new Refused('--restore goes only with --key.');
      return await restore({ db: await connect(account), project, backup, log });
    }
    if (!target || !/\.json$/i.test(target)) throw new Refused('Pass --report <file.json>.');
    if (options.apply) {
      if (folder || partText || anew || familyTitles) throw new Refused('--apply goes only with --key, --report and --first. The rest is in the report.');
      if (first !== undefined && !/^[1-9]\d*$/.test(first)) throw new Refused('--first is a number of photos.');
      checkPrivate(key);
      return await apply({ db: await connect(account), project, target, keyFile: key, first: first && Number(first), log });
    }
    if (first) throw new Refused('--first goes only with --apply.');
    if (!folder || !fs.existsSync(folder)) throw new Refused('Pass --folder <the folder that the paths in the notes start in>.');
    checkPrivate(target);
    if (inside(target, folder)) throw new Refused('The report has to be outside the scans.');
    if (fs.existsSync(target)) readJson(target, REPORT); // never over another file
    const part = partText?.split('/').map(Number);
    if (part && !(part.length === 2 && part.every(Number.isInteger) && part[0] >= 1 && part[0] <= part[1])) throw new Refused('--part is a number of parts, such as 1/6.');
    fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
    await report({ db: await connect(account), project, folder: path.resolve(folder), target: path.resolve(target), part, anew, familyTitles: Boolean(familyTitles), log });
    return 0;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    log(error.message);
    return 1;
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await run(process.argv.slice(2), { connect: async account => {
    const [{ initializeApp, cert }, { getFirestore }] = await Promise.all([import('firebase-admin/app'), import('firebase-admin/firestore')]);
    return getFirestore(initializeApp({ credential: cert(account) }));
  } }));
}
