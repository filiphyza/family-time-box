import { PhotoGone, type ArchivePhoto, type FieldPatch, type SuggestionWriter } from './archive';
import { AuthError } from './firestoreSource';

/** Most photos one call names. */
export const MAX_PHOTOS = 50;
/** No new photo is begun after so many milliseconds of a call: the hosted form ends it after 120 seconds, without an answer. */
export const SAVING_TIME = 80_000;
/** After so many photos in a row that could not be saved, the archive is out of reach. */
const MOST_FAILURES = 3;

/** The archive for one call: its photos, how to change them, how to read them again, and whether the call has taken so long that it has to end. */
export interface OpenArchive { photos: ArchivePhoto[]; writer: SuggestionWriter; reread: () => Promise<ArchivePhoto[]>; timeUp: () => boolean }
export interface PhotoResult { photoId: string; done: boolean; reason?: string }
type Plan = (photo: ArchivePhoto) => FieldPatch | null;
/** refused: by the plan. gone: not in the archive any more. failed: not saved; or `unsure`: it was sent, but no answer came. */
interface Line { outcome: 'done' | 'refused' | 'gone' | 'failed'; reason?: string; unsure?: boolean; plan?: Plan }
const NOT_SAVED = 'Could not be saved', UNSURE = 'It is not known whether it was saved';

/** Changes many photos, one after another, and keeps a line for each. A photo that is refused or cannot be saved does not stop the others. */
export class PhotoSaver {
  private readonly lines = new Map<string, Line>();
  private failures = 0;
  private stopped = false;
  /** Something was changed, not only found as it should be. */
  written = false;
  constructor(private readonly archive: Pick<OpenArchive, 'writer' | 'timeUp'>) {}

  get results() { return [...this.lines].map(([photoId, { outcome, reason }]): PhotoResult => ({ photoId, done: outcome === 'done', ...(reason ? { reason } : {}) })); }
  /** The same change again can still succeed. */
  get incomplete() { return [...this.lines.values()].some(({ outcome }) => outcome === 'failed'); }
  get unsure() { return [...this.lines.values()].some(({ unsure }) => unsure); }
  is(photoId: string, outcome: Line['outcome']) { return this.lines.get(photoId)?.outcome === outcome; }

  done(photoId: string) { this.lines.set(photoId, { outcome: 'done' }); }
  refuse(photoId: string, reason: string) { this.lines.set(photoId, { outcome: 'refused', reason }); }
  /** Not tried now; the same call again does it. */
  postpone(photoId: string, plan: Plan, reason: string) { this.lines.set(photoId, { outcome: 'failed', plan, reason: `Not tried, because ${reason}.` }); }

  /** The photo after the change; undefined when it was not made. `known`: the photo as this call has read it. */
  async save(photoId: string, plan: Plan, known?: ArchivePhoto): Promise<ArchivePhoto | undefined> {
    if (this.stopped) { this.postpone(photoId, plan, 'the photos before it could not be saved'); return undefined; }
    if (this.archive.timeUp()) {
      // What needs no save takes no time. One photo is always saved, so that the same call again gets further, however long reading takes.
      try { if (known && !plan(known)) { this.done(photoId); return known; } } catch (error) { this.refuse(photoId, (error as Error).message); return undefined; }
      if (this.written) { this.postpone(photoId, plan, 'the time for this call was over'); return undefined; }
    }
    let refused = false, sent = false;
    try {
      const { before, patch } = await this.archive.writer.updatePhoto(photoId, photo => {
        refused = false; // The plan runs again when the photo changed meanwhile, or when no answer came to a save that went through.
        try { const change = plan(photo); if (change) sent = true; return change; } catch (error) { refused = true; throw error; }
      });
      this.failures = 0;
      this.done(photoId);
      if (sent) this.written = true;
      return { ...before, ...patch };
    } catch (error) {
      const { message } = error as Error, noAccess = error instanceof AuthError;
      if (refused || error instanceof PhotoGone) {
        this.failures = 0; // The archive answered.
        if (refused) this.refuse(photoId, message); else this.gone(photoId);
        return undefined;
      }
      // Not allowed to write at all: that is the answer, not one line for each photo.
      if (noAccess && !this.written && !this.unsure) throw error;
      this.stopped = noAccess || ++this.failures >= MOST_FAILURES;
      const unsure = sent && !noAccess;
      this.lines.set(photoId, { outcome: 'failed', plan, unsure, reason: `${unsure ? UNSURE : NOT_SAVED}: ${message}` });
      return undefined;
    }
  }
  private gone(photoId: string) { this.lines.set(photoId, { outcome: 'gone', reason: 'It is not in the archive any more.' }); }

  /** Settles by the archive as it is now what became of the failed ones: a photo with nothing left to do was saved after all. */
  recheck(photos: Map<string, ArchivePhoto>) {
    for (const [photoId, line] of this.lines) if (line.outcome === 'failed') {
      const photo = photos.get(photoId);
      if (!photo) { this.gone(photoId); continue; }
      try {
        if (line.plan!(photo)) { line.unsure = false; line.reason = line.reason!.replace(UNSURE, NOT_SAVED); continue; }
        this.done(photoId);
        if (line.unsure) this.written = true;
      } catch (error) { this.refuse(photoId, (error as Error).message); }
    }
  }
}

/** One change for each photo. The same call again finishes what was interrupted, because a plan gives null for what is done. */
export const saveEach = async (archive: OpenArchive, plans: Map<string, Plan>, savedNote: string): Promise<{ saved: boolean | 'unknown'; results: PhotoResult[]; note?: string }> => {
  const saver = new PhotoSaver(archive), known = new Map(archive.photos.map(photo => [photo.id, photo]));
  for (const [id, plan] of plans) if (known.has(id)) await saver.save(id, plan, known.get(id)); else saver.refuse(id, 'No photo with this id.');
  // When no answer came to a save, the archive says whether it went through. If it cannot be read either, that stays unknown.
  const now = saver.unsure ? await archive.reread().catch(() => undefined) : undefined;
  if (now) saver.recheck(new Map(now.map(photo => [photo.id, photo])));
  const note = [
    saver.incomplete ? 'Not everything is saved. To finish it, send the same call again: what is done already stays as it is.' : '',
    saver.written ? savedNote : saver.results.every(({ done }) => done) ? 'Everything was already as asked, so nothing was written.' : '',
  ].filter(Boolean).join(' ');
  return { saved: saver.written || (saver.unsure ? 'unknown' : false), results: saver.results, ...(note ? { note } : {}) };
};
