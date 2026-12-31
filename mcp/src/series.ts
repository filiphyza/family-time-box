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

/** `saved`: this call changed something. */
export interface SeriesAnswer { saved: boolean; series: { id: string; name: string; photos: number } | null; results: PhotoResult[]; note?: string }

const cleanName = (name: string) => {
  const value = name.trim();
  if (!value) throw new Error('The name of the series is empty.');
  if (value.length > MAX_SERIES_NAME) throw new Error(`Keep the name of the series under ${MAX_SERIES_NAME} characters.`);
  return value;
};

/** The archive as this call finds and changes it. */
const open = (photos: ArchivePhoto[], writer: SuggestionWriter) => {
  const loaded = new Map(inAppOrder(photos).map(photo => [photo.id, photo])), now = new Map(loaded);
  const all = () => collectSeries([...now.values()] as Photo[]), before = all();
  const saver = new PhotoSaver(writer);
  const save = async (id: string, plan: (photo: ArchivePhoto) => PhotoPatch | null) => {
    const photo = await saver.save(id, plan);
    if (photo) now.set(id, photo); else if (saver.is(id, 'gone')) now.delete(id);
    return Boolean(photo);
  };
  return {
    before, saver, save, all, loaded,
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
    /** Changes a photo of a series; one that is already so is not written again. */
    change: async (id: string, plan: (photo: ArchivePhoto) => PhotoPatch | null) => {
      if (plan(now.get(id)!)) return save(id, plan);
      saver.done(id);
      return true;
    },
    answer: (id: string, name: string, goOn: string): SeriesAnswer => {
      const after = all(), series = after.find(item => item.id === id), was = before.some(item => item.id === id), saved = saver.written;
      const notes = [
        goOn,
        ...before.filter(old => !after.some(item => item.id === old.id)).map(old => `The series "${old.name}" has no photos left, so it is gone.`),
        saved ? 'Reload the app to see the change.' : saver.results.every(({ done }) => done) ? 'Everything was already as asked, so nothing was written.' : '',
      ].filter(Boolean);
      return { saved, series: series || was ? { id, name: series?.name ?? name, photos: series?.photos.length ?? 0 } : null, results: saver.results, ...(notes.length ? { note: notes.join(' ') } : {}) };
    },
  };
};
/** What to leave out of a repeated call: with an id that is not in the archive it would be refused as a whole. */
const without = (gone: string[]) => gone.length ? `, without the photos ${JSON.stringify(gone)}, which are not in the archive any more` : '';

export interface CreateSeries { name: string; photoIds: string[]; coverPhotoId?: string; move?: boolean }

export const createSeries = async (photos: ArchivePhoto[], writer: SuggestionWriter, input: CreateSeries): Promise<SeriesAnswer> => {
  const archive = open(photos, writer), name = cleanName(input.name), ids = [...new Set(input.photoIds)], { coverPhotoId, move = false } = input;
  if (!ids.length) throw new Error('A series needs at least one photo.');
  if (ids.length > MAX_PHOTOS) throw new Error(`Give at most ${MAX_PHOTOS} photos in one call; add the others with update_series.`);
  archive.known(ids);
  if (coverPhotoId && !ids.includes(coverPhotoId)) throw new Error('coverPhotoId has to be one of photoIds.');
  /** The calls that finish it. Photos that would be refused without `move` are apart, because the user has to want that. */
  const goOn = (series: string, left: string[], cover: boolean) => {
    const elsewhere = left.filter(id => archive.saver.is(id, 'refused') || !move && archive.loaded.get(id)?.series), free = left.filter(id => !elsewhere.includes(id));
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
  const { saver } = archive, left = ids.filter(id => !saver.is(id, 'done') && !saver.is(id, 'gone'));
  return archive.answer(series.id, name, !left.length ? ''
    : saver.anyDone ? `The series exists now, without the photos that are not done. Do not create it again. ${goOn(series.id, left, Boolean(coverPhotoId && left.includes(coverPhotoId)))}`
      : saver.incomplete ? `The series was not made. Send the same call again${without(ids.filter(id => saver.is(id, 'gone')))}.` : '');
};

export interface UpdateSeries { series: string; name?: string; coverPhotoId?: string; addPhotoIds?: string[]; removePhotoIds?: string[]; move?: boolean }

export const updateSeries = async (photos: ArchivePhoto[], writer: SuggestionWriter, input: UpdateSeries): Promise<SeriesAnswer> => {
  const archive = open(photos, writer), { saver, save, change, put } = archive, { coverPhotoId, move = false } = input;
  const newName = input.name === undefined ? undefined : cleanName(input.name);
  const adding = [...new Set(input.addPhotoIds)], removing = [...new Set(input.removePhotoIds)];
  if (newName === undefined && !coverPhotoId && !adding.length && !removing.length) throw new Error('Give at least one of name, coverPhotoId, addPhotoIds or removePhotoIds.');
  if (adding.length + removing.length > MAX_PHOTOS) throw new Error(`Add and remove at most ${MAX_PHOTOS} photos in one call.`);
  const both = adding.filter(id => removing.includes(id));
  if (both.length) throw new Error(`Nothing was saved. To add and to remove at once: ${both.join(', ')}.`);

  const renamed = newName === undefined || archive.before.some(({ id }) => id === input.series.trim()) || seriesCalled(archive.before, input.series).length ? [] : seriesCalled(archive.before, newName);
  if (renamed.length) throw new Error(`There is no series "${input.series}", but there is ${renamed.map(named).join(' and ')}. If an earlier call renamed it, use its id.`);
  const { id, name: oldName, photos: members } = findSeries(photos, input.series), name = newName ?? oldName;
  archive.known([...adding, ...removing, ...(coverPhotoId ? [coverPhotoId] : [])]);
  if (coverPhotoId && (removing.includes(coverPhotoId) || !(adding.includes(coverPhotoId) || members.some(photo => photo.id === coverPhotoId)))) throw new Error('Nothing was saved. The cover has to be a photo of the series, or one that is added in this call.');
  const taken = fold(name) === fold(oldName) ? [] : seriesCalled(archive.before, name).filter(item => item.id !== id);
  if (taken.length) throw new Error(`Nothing was saved. There is already a series ${taken.map(named).join(' and ')}. Choose another name.`);

  // The photos that were in the series are renamed last: when a call breaks off without an answer, the same call still finds the series by the old name.
  for (const photoId of adding) await put(photoId, { id, name }, move, photoId === coverPhotoId);
  // Without the photos that were to replace them, taking out the last ones would end the series.
  const emptied = adding.some(photoId => !saver.is(photoId, 'done')) && Boolean(archive.all().find(item => item.id === id)?.photos.every(photo => removing.includes(photo.id)));
  for (const photoId of removing) {
    if (emptied) { saver.refuse(photoId, 'Not taken out: the photos to be added are not in the series, so it would be left empty.'); continue; }
    await save(photoId, photo => {
      if (photo.series && photo.series.id !== id) throw staysElsewhere(photo);
      return planPutInSeries(photo, null, false);
    });
  }
  const current = archive.all().find(item => item.id === id);
  const newCover = current?.photos.some(photo => photo.id === coverPhotoId) ? coverPhotoId : undefined;
  if (current && (newName !== undefined || newCover)) {
    // As in the app, name and cover go to each photo in one write. The new cover comes first, on the photo as it is now: without it the old one stays.
    const edit = (coverId: string) => (photo: ArchivePhoto) => planEditSeries(photo, id, { name, coverId });
    const covered = newCover ? await save(newCover, edit(newCover)) : false;
    if (newName !== undefined || covered) for (const photo of current.photos) {
      if (photo.id !== newCover && !removing.includes(photo.id)) await change(photo.id, edit(covered ? newCover! : current.cover.id));
    }
  }
  // By its id: after a rename the old name finds nothing.
  const asked = [...adding, ...removing, ...(coverPhotoId ? [coverPhotoId] : [])], refusedAdds = adding.some(photoId => saver.is(photoId, 'refused'));
  const noCover = coverPhotoId && !adding.includes(coverPhotoId) && saver.is(coverPhotoId, 'refused');
  return archive.answer(id, name, !(saver.incomplete || refusedAdds) || !archive.all().some(item => item.id === id) ? ''
    : `Not everything is saved. To finish it, send the same call again with series "${id}"${without([...new Set(asked)].filter(photoId => saver.is(photoId, 'gone')))}${noCover ? ', without coverPhotoId, because that photo is not in the series any more' : ''}${
      refusedAdds ? ', and with move: true, only when the user wants to take photos out of another series' : ''}. What is done stays.`);
};

export const dissolveSeries = async (photos: ArchivePhoto[], writer: SuggestionWriter, reference: string): Promise<SeriesAnswer> => {
  const archive = open(photos, writer), { id, name, photos: members } = findSeries(photos, reference);
  for (const photo of members) await archive.save(photo.id, stored => planEditSeries(stored, id, null));
  return archive.answer(id, name, archive.saver.incomplete ? `Not everything is saved. To finish it, call dissolve_series again with series "${id}".` : '');
};
