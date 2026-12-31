import { PhotoGone, type ArchivePhoto, type FieldPatch, type SuggestionWriter } from './archive';
import { AuthError } from './firestoreSource';

/** Most photos one call names. */
export const MAX_PHOTOS = 50;
/** After so many photos in a row that could not be saved, the archive is out of reach. */
const MOST_FAILURES = 3;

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
  constructor(private readonly writer: SuggestionWriter) {}

  get results() { return [...this.lines].map(([photoId, { outcome, reason }]): PhotoResult => ({ photoId, done: outcome === 'done', ...(reason ? { reason } : {}) })); }
  /** The same change again can still succeed. */
  get incomplete() { return [...this.lines.values()].some(({ outcome }) => outcome === 'failed'); }
  get unsure() { return [...this.lines.values()].some(({ unsure }) => unsure); }
  is(photoId: string, outcome: Line['outcome']) { return this.lines.get(photoId)?.outcome === outcome; }

  done(photoId: string) { this.lines.set(photoId, { outcome: 'done' }); }
  refuse(photoId: string, reason: string) { this.lines.set(photoId, { outcome: 'refused', reason }); }
  /** Not tried now; the same call again does it. */
  postpone(photoId: string, plan: Plan, reason: string) { this.lines.set(photoId, { outcome: 'failed', plan, reason: `Not tried, because ${reason}.` }); }

  /** The photo after the change; undefined when it was not made. */
  async save(photoId: string, plan: Plan): Promise<ArchivePhoto | undefined> {
    if (this.stopped) { this.postpone(photoId, plan, 'the photos before it could not be saved'); return undefined; }
    let refused = false, sent = false;
    try {
      const { before, patch } = await this.writer.updatePhoto(photoId, photo => {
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
