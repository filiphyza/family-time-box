import { PhotoGone, type ArchivePhoto, type FieldPatch, type SuggestionWriter } from './archive';
import { AuthError } from './firestoreSource';

/** Most photos one call names. */
export const MAX_PHOTOS = 50;
/** After so many photos in a row that could not be saved, the archive is out of reach. */
const MOST_FAILURES = 3;

export interface PhotoResult { photoId: string; done: boolean; reason?: string }
/** refused: by the plan. gone: not in the archive any more. failed: could not be saved, or it is not known whether it was. */
type Outcome = 'done' | 'refused' | 'gone' | 'failed';

/** Changes many photos, one after another, and keeps a line for each. A photo that is refused or cannot be saved does not stop the others. */
export class PhotoSaver {
  private readonly lines = new Map<string, { outcome: Outcome; reason?: string }>();
  private failures = 0;
  private stopped = false;
  /** Something was changed, not only found as it should be. */
  written = false;
  constructor(private readonly writer: SuggestionWriter) {}

  get results() { return [...this.lines].map(([photoId, { outcome, reason }]): PhotoResult => ({ photoId, done: outcome === 'done', ...(reason ? { reason } : {}) })); }
  private any(wanted: Outcome) { return [...this.lines.values()].some(({ outcome }) => outcome === wanted); }
  get anyDone() { return this.any('done'); }
  /** The same change again can still succeed. */
  get incomplete() { return this.any('failed'); }
  is(photoId: string, outcome: Outcome) { return this.lines.get(photoId)?.outcome === outcome; }

  done(photoId: string) { this.lines.set(photoId, { outcome: 'done' }); }
  refuse(photoId: string, reason: string) { this.lines.set(photoId, { outcome: 'refused', reason }); }

  /** The photo after the change; undefined when it was not made. */
  async save(photoId: string, plan: (photo: ArchivePhoto) => FieldPatch | null): Promise<ArchivePhoto | undefined> {
    const leave = (outcome: Outcome, reason: string) => { this.lines.set(photoId, { outcome, reason }); return undefined; };
    if (this.stopped) return leave('failed', 'Not tried, because the photos before it could not be saved.');
    let refused = false;
    try {
      const { before, patch } = await this.writer.updatePhoto(photoId, photo => {
        refused = false; // The plan runs again when the photo changed meanwhile.
        try { return plan(photo); } catch (error) { refused = true; throw error; }
      });
      this.failures = 0;
      this.done(photoId);
      if (patch) this.written = true;
      return { ...before, ...patch };
    } catch (error) {
      const { message } = error as Error;
      if (refused) { this.failures = 0; return leave('refused', message); }
      // Deleted meanwhile; the archive answered.
      if (error instanceof PhotoGone) { this.failures = 0; return leave('gone', 'It is not in the archive any more.'); }
      // Not allowed to write at all: that is the answer, not one line for each photo.
      if (error instanceof AuthError && !this.anyDone) throw error;
      this.stopped = error instanceof AuthError || ++this.failures >= MOST_FAILURES;
      return leave('failed', `Could not be saved: ${message}`);
    }
  }
}
