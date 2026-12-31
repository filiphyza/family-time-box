import { randomUUID } from 'node:crypto';
import type { Photo } from '../../types';
import { collectSeries, editSeries, putInSeries, seriesDates, type PhotoSeries } from '../../utils/photoSeries';
import type { ArchivePhoto, SuggestionWriter } from './archive';
import { MAX_PHOTOS, PhotoSaver, type PhotoResult } from './photoSaver';
import { confirmedValue, findSeries, fold, seriesCalled } from './queries';
import type { PhotoPatch } from './suggestions';

/**
 * Photo series through the connector. The rules are the app's own (utils/photoSeries.ts); here the difference they make
 * to one photo becomes its patch, and many photos are saved so that the same call can finish what was interrupted.
 */

export { findSeries };
export const MAX_SERIES_NAME = 120; // as in the app

/** What the app's rule changes on the photo; null when nothing. */
const difference = (photo: ArchivePhoto, rule: (photo: Photo) => Photo): PhotoPatch | null => {
  const after = rule(photo as Photo), patch: PhotoPatch = {};
  for (const field of ['series', 'notInSeries'] as const) if (after[field] !== photo[field]) patch[field] = after[field];
  return Object.keys(patch).length ? patch : null;
};

/** Puts the photo in the series, or takes it out of its own. null: nothing to do. */
export const planPutInSeries = (photo: ArchivePhoto, series: { id: string; name: string } | null, move: boolean): PhotoPatch | null => {
  if (series && photo.series && photo.series.id !== series.id && !move) throw new Error(`It is in the series "${photo.series.name}" and stays there. Only move: true moves it; pass that when the user wants it.`);
  return difference(photo, stored => putInSeries(stored, series));
};

const staysElsewhere = (photo: ArchivePhoto) => new Error(`It is in the series "${photo.series!.name}" now and stays there.`);

/** Renames the series and sets its cover, or dissolves it (null). A photo that is in another series by now is refused, for a rename or cover also one in none. */
export const planEditSeries = (photo: ArchivePhoto, id: string, edit: { name: string; coverId: string } | null): PhotoPatch | null => {
  if (photo.series && photo.series.id !== id) throw staysElsewhere(photo);
  if (edit && !photo.series) throw new Error('It is not in the series any more: somebody took it out meanwhile.');
  return difference(photo, stored => editSeries(stored, id, edit));
};

const counted = (count: number) => `${count} ${count === 1 ? 'photo' : 'photos'}`;
const named = ({ id, name, photos }: PhotoSeries) => `"${name}" [id ${id}, ${counted(photos.length)}]`;
/** Newest first, as the app keeps them: without a chosen cover the first photo stands for the series. */
const inAppOrder = (photos: ArchivePhoto[]) => [...photos].sort((a, b) => (b.uploadDate || 0) - (a.uploadDate || 0));

export const listSeries = (photos: ArchivePhoto[], text = '') => {
  const words = fold(text).split(/\s+/).filter(Boolean);
  const series = collectSeries(inAppOrder(photos) as Photo[]).filter(({ name }) => words.every(word => fold(name).includes(word)))
    .sort((a, b) => a.name.localeCompare(b.name, 'sk', { numeric: true }));
  return { total: series.length, series: series.map(item => ({
    id: item.id, name: item.name,
    // A date that is only suggested is no date of the series.
    dates: seriesDates(item.photos.map(photo => ({ ...photo, dateOfPhoto: confirmedValue(photo, 'dateOfPhoto') })), 'en') || 'unknown',
    photos: item.photos.length, coverPhotoId: item.cover.id,
  })) };
};

/** The archive for one call: its photos, how to change them, and how to read them again. */
export interface SeriesArchive { photos: ArchivePhoto[]; writer: SuggestionWriter; reread: () => Promise<ArchivePhoto[]> }
/** `saved`: whether this call changed something. */
export interface SeriesAnswer { saved: boolean | 'unknown'; series: { id: string; name: string; photos: number } | null; results: PhotoResult[]; note?: string }

const cleanName = (name: string) => {
  const value = name.trim();
  if (!value) throw new Error('The name of the series is empty.');
  if (value.length > MAX_SERIES_NAME) throw new Error(`Keep the name of the series under ${MAX_SERIES_NAME} characters.`);
  return value;
};
const byId = (photos: ArchivePhoto[]) => new Map(inAppOrder(photos).map(photo => [photo.id, photo]));

/** The archive as this call finds and changes it. */
const open = ({ photos, writer, reread }: SeriesArchive) => {
  const loaded = byId(photos), saver = new PhotoSaver(writer);
  let now = new Map(loaded);
  const all = () => collectSeries([...now.values()] as Photo[]), before = all();
  const find = (id: string) => all().find(item => item.id === id);
  const save = async (id: string, plan: (photo: ArchivePhoto) => PhotoPatch | null) => {
    const photo = await saver.save(id, stored => { now.set(id, stored); return plan(stored); });
    if (photo) now.set(id, photo); else if (saver.is(id, 'gone')) now.delete(id);
    return Boolean(photo);
  };
  /** When no answer came to a save, the archive says whether it went through. If it cannot be read either, that stays unknown. */
  const settle = async () => {
    if (!saver.unsure) return;
    try { now = byId(await reread()); } catch { return; }
    saver.recheck(now);
  };
  return {
    before, saver, save, settle, find,
    photo: (id: string) => now.get(id),
    known: (ids: string[]) => {
      const missing = [...new Set(ids)].filter(id => !loaded.has(id));
      if (missing.length) throw new Error(`Nothing was saved. No photo with id ${missing.map(id => `"${id}"`).join(', ')}.`);
    },
    /** Puts a photo in the series, in one write also as its cover. */
    put: (id: string, series: { id: string; name: string }, move: boolean, cover: boolean) => save(id, photo => {
      // `move` was meant for the series the photo was in when the call came.
      if (photo.series && photo.series.id !== series.id && photo.series.id !== loaded.get(id)?.series?.id) throw staysElsewhere(photo);
      const patch = planPutInSeries(photo, series, move);
      const edit = cover ? planEditSeries({ ...photo, ...patch }, series.id, { name: series.name, coverId: id }) : null;
      return patch || edit ? { ...patch, ...edit } : null;
    }),
    answer: (id: string, name: string, goOn: string): SeriesAnswer => {
      const after = all(), series = find(id), was = before.some(item => item.id === id), saved = saver.written || (saver.unsure ? 'unknown' : false);
      const notes = [
        goOn,
        ...before.filter(old => !after.some(item => item.id === old.id)).map(old => `The series "${old.name}" has no photos left, so it is gone.`),
        saved === true ? 'Reload the app to see the change.' : saver.results.every(({ done }) => done) ? 'Everything was already as asked, so nothing was written.' : '',
      ].filter(Boolean);
      return { saved, series: series || was ? { id, name: series?.name ?? name, photos: series?.photos.length ?? 0 } : null, results: saver.results, ...(notes.length ? { note: notes.join(' ') } : {}) };
    },
  };
};
type Open = ReturnType<typeof open>;

/** What to leave out of a repeated call, which would be refused as a whole or undo what somebody did meanwhile. */
const without = (photoIds: string[], cover: boolean) => [
  photoIds.length ? `, without the photos ${JSON.stringify(photoIds)}, which were deleted or taken out meanwhile` : '', cover ? `${photoIds.length ? ' and' : ','} without coverPhotoId` : '',
].join('');
const LOOK = 'No answer came to a save, so it is not known what was saved. Look with list_series first.';
/** How to finish a change of a series that was there. */
const finish = (archive: Open, id: string, again: string) => !archive.find(id) ? ''
  : archive.saver.unsure ? `${LOOK} If the series "${id}" is there, ${again}. If it is not, nothing is left to do.` : `Not everything is saved. To finish it, ${again}.`;

export interface CreateSeries { name: string; photoIds: string[]; coverPhotoId?: string; move?: boolean }

export const createSeries = async (source: SeriesArchive, input: CreateSeries): Promise<SeriesAnswer> => {
  const archive = open(source), { saver } = archive, name = cleanName(input.name), ids = [...new Set(input.photoIds)], { coverPhotoId, move = false } = input;
  if (!ids.length) throw new Error('A series needs at least one photo.');
  if (ids.length > MAX_PHOTOS) throw new Error(`Give at most ${MAX_PHOTOS} photos in one call; add the others with update_series.`);
  archive.known(ids);
  if (coverPhotoId && !ids.includes(coverPhotoId)) throw new Error('coverPhotoId has to be one of photoIds.');
  /** The calls that finish it. Photos that would be refused without `move` are apart, because the user has to want that. */
  const goOn = (series: string, left: string[], cover: boolean) => {
    const elsewhere = left.filter(id => saver.is(id, 'refused') || !move && archive.photo(id)?.series), free = left.filter(id => !elsewhere.includes(id));
    const update = (add: string[], withCover: boolean, moving: boolean) =>
      `call update_series with series "${series}"${add.length ? ` and addPhotoIds ${JSON.stringify(add)}` : ''}${withCover ? ` and coverPhotoId "${coverPhotoId}"` : ''}${moving ? ' and move: true' : ''}`;
    const coverElsewhere = cover && elsewhere.includes(coverPhotoId!), coverHere = cover && !coverElsewhere;
    return [
      ...(free.length || coverHere ? [`To finish it, ${update(free, coverHere, move && free.length > 0)}.`] : []),
      ...(elsewhere.length ? [`For the photos in another series, only when the user wants to take them out of it, ${update(elsewhere, coverElsewhere, true)}.`] : []),
    ].join(' ');
  };

  const taken = seriesCalled(archive.before, name);
  if (taken.length) {
    // Perhaps this very call was interrupted before: then it says how to finish it. It never makes a second series.
    const [same] = taken, left = ids.filter(id => !same.photos.some(photo => photo.id === id)), cover = Boolean(coverPhotoId && same.cover.id !== coverPhotoId);
    const help = taken.length > 1 || left.length === ids.length ? 'To add photos to it use update_series with its id, or choose another name.'
      : left.length || cover ? `${ids.length - left.length} of these ${counted(ids.length)} are in it already. ${goOn(same.id, left, cover)}`
        : 'All these photos are in it already, so there is nothing left to do.';
    throw new Error(`Nothing was saved. There is already a series ${taken.map(named).join(' and ')}. ${help}`);
  }

  const series = { id: randomUUID(), name };
  for (const id of ids) await archive.put(id, series, move, id === coverPhotoId);
  await archive.settle();
  const left = ids.filter(id => !saver.is(id, 'done') && !saver.is(id, 'gone')), gone = ids.filter(id => saver.is(id, 'gone'));
  const next = goOn(series.id, left, Boolean(coverPhotoId && left.includes(coverPhotoId)));
  const again = `Send the same call again${without(gone, Boolean(coverPhotoId && gone.includes(coverPhotoId)))}.`;
  return archive.answer(series.id, name, !left.length ? ''
    : archive.find(series.id) ? `The series exists now, without the photos that are not done. Do not create it again. ${next}`
      : saver.unsure ? `${LOOK} If the series "${series.id}" is there, do not create it again. ${next} If it is not there: ${again}`
        : saver.incomplete ? `The series was not made. ${again}` : '');
};

export interface UpdateSeries { series: string; name?: string; coverPhotoId?: string; addPhotoIds?: string[]; removePhotoIds?: string[]; move?: boolean }

export const updateSeries = async (source: SeriesArchive, input: UpdateSeries): Promise<SeriesAnswer> => {
  const archive = open(source), { saver, save, put, settle, photo: photoNow } = archive, { coverPhotoId, move = false } = input;
  const newName = input.name === undefined ? undefined : cleanName(input.name);
  const adding = [...new Set(input.addPhotoIds)], removing = [...new Set(input.removePhotoIds)];
  if (newName === undefined && !coverPhotoId && !adding.length && !removing.length) throw new Error('Give at least one of name, coverPhotoId, addPhotoIds or removePhotoIds.');
  if (adding.length + removing.length > MAX_PHOTOS) throw new Error(`Add and remove at most ${MAX_PHOTOS} photos in one call.`);
  const both = adding.filter(id => removing.includes(id));
  if (both.length) throw new Error(`Nothing was saved. To add and to remove at once: ${both.join(', ')}.`);

  const renamed = newName === undefined || archive.before.some(({ id }) => id === input.series.trim()) || seriesCalled(archive.before, input.series).length ? [] : seriesCalled(archive.before, newName);
  if (renamed.length) throw new Error(`There is no series "${input.series}", but there is ${renamed.map(named).join(' and ')}. If an earlier call renamed it, use its id.`);
  const old = findSeries(inAppOrder(source.photos), input.series), { id } = old, name = newName ?? old.name;
  archive.known([...adding, ...removing, ...(coverPhotoId ? [coverPhotoId] : [])]);
  if (coverPhotoId && (removing.includes(coverPhotoId) || !(adding.includes(coverPhotoId) || old.photos.some(photo => photo.id === coverPhotoId)))) throw new Error('Nothing was saved. The cover has to be a photo of the series, or one that is added in this call.');
  const taken = fold(name) === fold(old.name) ? [] : seriesCalled(archive.before, name).filter(item => item.id !== id);
  if (taken.length) throw new Error(`Nothing was saved. There is already a series ${taken.map(named).join(' and ')}. Choose another name.`);

  // The photos that were in the series are renamed last: when a call breaks off without an answer, the same call still finds the series by the old name.
  for (const photoId of adding) await put(photoId, { id, name }, move, photoId === coverPhotoId);
  await settle();
  // Without the photos that were to replace them, taking out the last ones would end the series.
  const emptied = adding.some(photoId => !saver.is(photoId, 'done')) && Boolean(archive.find(id)?.photos.every(photo => removing.includes(photo.id)));
  const takeOut = (photo: ArchivePhoto) => {
    if (photo.series && photo.series.id !== id) throw staysElsewhere(photo);
    return planPutInSeries(photo, null, false);
  };
  for (const photoId of removing) {
    if (!emptied) await save(photoId, takeOut);
    else if (saver.incomplete) saver.postpone(photoId, takeOut, 'the photos to be added are not in the series yet, so it would be left empty');
    else saver.refuse(photoId, 'Not taken out: the photos to be added are not in the series, so it would be left empty.');
  }

  // As in the app, name and cover go to each photo in one write. The new cover comes first, on the photo as it is now: without it the old one stays.
  const edit = (coverId: string) => (photo: ArchivePhoto) => planEditSeries(photo, id, { name, coverId });
  if (coverPhotoId && photoNow(coverPhotoId)?.series?.id === id && !saver.is(coverPhotoId, 'failed')) await save(coverPhotoId, edit(coverPhotoId));
  await settle();
  const current = archive.find(id), hasCover = Boolean(coverPhotoId && saver.is(coverPhotoId, 'done'));
  if (current && (newName !== undefined || coverPhotoId)) {
    const others = current.photos.filter(photo => photo.id !== coverPhotoId && !removing.includes(photo.id));
    if (coverPhotoId && saver.is(coverPhotoId, 'failed')) {
      for (const photo of others) if (edit(coverPhotoId)(photo)) saver.postpone(photo.id, edit(coverPhotoId), 'the new cover could not be saved');
    } else if (newName !== undefined || hasCover) {
      const plan = edit(hasCover ? coverPhotoId! : (others.find(photo => photo.id === old.cover.id) ?? others[0])?.id ?? '');
      for (const { id: photoId } of others) if (plan(photoNow(photoId)!)) await save(photoId, plan); else saver.done(photoId); // not written again
    }
  }
  await settle();

  const refused = adding.filter(photoId => saver.is(photoId, 'refused')), moving = refused.some(photoId => photoNow(photoId)?.series);
  const leave = [...adding, ...removing].filter(photoId => saver.is(photoId, 'gone') || refused.includes(photoId) && !photoNow(photoId)?.series);
  const noCover = Boolean(coverPhotoId && (leave.includes(coverPhotoId) || !adding.includes(coverPhotoId) && photoNow(coverPhotoId)?.series?.id !== id));
  // By its id: after a rename the old name finds nothing.
  return archive.answer(id, name, !saver.incomplete && !moving ? '' : finish(archive, id,
    `send the same call again with series "${id}"${without(leave, noCover)}${moving ? ', and with move: true, only when the user wants to take photos out of another series' : ''}`));
};

export const dissolveSeries = async (source: SeriesArchive, reference: string): Promise<SeriesAnswer> => {
  const archive = open(source), { id, name, photos: members } = findSeries(source.photos, reference);
  for (const photo of members) await archive.save(photo.id, stored => planEditSeries(stored, id, null));
  await archive.settle();
  return archive.answer(id, name, archive.saver.incomplete ? finish(archive, id, `call dissolve_series again with series "${id}"`) : '');
};
