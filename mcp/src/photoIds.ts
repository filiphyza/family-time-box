import { currentPhotoId } from '../../utils/duplicatePairs';
import type { ArchivePhoto } from './archive';

/** Photo ids as a call gave them, for the photos as they are now: the id of a photo that was joined into another one means that one, and the answer says so. */
export const photoIds = (photos: ArchivePhoto[]) => {
  const current = currentPhotoId(photos), joined = new Map<string, string>();
  const one = (id: string) => { const now = current(id); if (now !== id) joined.set(id, now); return now; };
  const lines = () => [...joined].map(([old, now]) => `${old} was joined into ${now}`);
  return {
    one, lines,
    /** Two ids that lead to the same photo count once. */
    list: (ids: string[]) => [...new Set(ids.map(one))],
    inAnswer: <T extends object>(answer: T): T & { joined?: string[] } => joined.size ? { ...answer, joined: lines() } : answer,
    inError: (error: unknown) => joined.size ? new Error(`${(error as Error).message} (${lines().join('; ')})`, { cause: error }) : error,
  };
};
export type PhotoIds = ReturnType<typeof photoIds>;
