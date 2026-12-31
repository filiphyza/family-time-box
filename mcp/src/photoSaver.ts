import type { ArchivePhoto, FieldPatch, SuggestionWriter } from './archive';
import { AuthError } from './firestoreSource';

/** Most photos one call names. */
export const MAX_PHOTOS = 50;
/** After so many photos in a row that could not be saved, the archive is out of reach. */
const MOST_FAILURES = 3;

export interface PhotoResult { photoId: string; done: boolean; reason?: string }

/** Changes many photos, one after another, and keeps a line for each. A photo that is refused or cannot be saved does not stop the others. */
export class PhotoSaver {
  private readonly lines = new Map<string, PhotoResult>();
  private failures = 0;
  private stopped = false;
  /** Something could not be saved, or it is not known whether it was. A refusal by the plan does not count. */
  incomplete = false;
  constructor(private readonly writer: SuggestionWriter) {}

  get results() { return [...this.lines.values()]; }
  get anyDone() { return this.results.some(({ done }) => done); }

  done(photoId: string) { this.lines.set(photoId, { photoId, done: true }); }

  /** The photo after the change; undefined when it was not made. */
  async save(photoId: string, plan: (photo: ArchivePhoto) => FieldPatch | null): Promise<ArchivePhoto | undefined> {
    const leave = (reason: string) => { this.lines.set(photoId, { photoId, done: false, reason }); return undefined; };
    if (this.stopped) return leave('Not tried, because the photos before it could not be saved.');
    let refused = false;
    try {
      const { before, patch } = await this.writer.updatePhoto(photoId, photo => {
        refused = false; // The plan runs again when the photo changed meanwhile.
        try { return plan(photo); } catch (error) { refused = true; throw error; }
      });
      this.failures = 0;
      this.done(photoId);
      return { ...before, ...patch };
    } catch (error) {
      const { message } = error as Error;
      if (refused) { this.failures = 0; return leave(message); }
      // Not allowed to write at all: that is the answer, not one line for each photo.
      if (error instanceof AuthError && !this.anyDone) throw error;
      this.incomplete = true;
      this.stopped = error instanceof AuthError || ++this.failures >= MOST_FAILURES;
      return leave(`Could not be saved: ${message}`);
    }
  }
}
