import type { FaceTag, Photo, QuarterTurns, RestoredFrame } from '../types';

// Face tags describe the original scan. A restored version may show only a part of it (its border was
// removed) or be turned; these functions convert positions between the two. All values are percentages.

interface Point { x: number; y: number }

export const turn = ({ x, y }: Point, turns: number): Point =>
  turns === 1 ? { x: 100 - y, y: x } : turns === 2 ? { x: 100 - x, y: 100 - y } : turns === 3 ? { x: y, y: 100 - x } : { x, y };

/** Everything on a photo that has a position, after its original and restored version were turned clockwise. */
export const turnPositions = ({ faceTags, rejectedFaces, restoredFrame }: Photo, turns: QuarterTurns): Pick<Photo, 'faceTags' | 'rejectedFaces' | 'restoredFrame'> => {
  const turned: Pick<Photo, 'faceTags' | 'rejectedFaces' | 'restoredFrame'> = { faceTags: (faceTags || []).map(tag => ({ ...tag, ...turn(tag, turns) })) };
  if (rejectedFaces) turned.rejectedFaces = rejectedFaces.map(face => ({ ...face, ...turn(face, turns) }));
  if (restoredFrame) {
    const one = turn(restoredFrame, turns), other = turn({ x: restoredFrame.x + restoredFrame.width, y: restoredFrame.y + restoredFrame.height }, turns);
    turned.restoredFrame = { ...restoredFrame, x: Math.min(one.x, other.x), y: Math.min(one.y, other.y), width: Math.abs(one.x - other.x), height: Math.abs(one.y - other.y) };
  }
  return turned;
};
const inside = (value: number) => Math.max(0, Math.min(100, value));

export const toRestored = (point: Point, frame?: RestoredFrame): Point => {
  if (!frame) return { x: point.x, y: point.y };
  const { x, y } = turn(point, frame.turns ?? 0);
  return { x: inside((x - frame.x) / frame.width * 100), y: inside((y - frame.y) / frame.height * 100) };
};

export const toOriginal = (point: Point, frame?: RestoredFrame): Point => {
  if (!frame) return { x: point.x, y: point.y };
  const { x, y } = turn({ x: frame.x + point.x / 100 * frame.width, y: frame.y + point.y / 100 * frame.height }, (4 - (frame.turns ?? 0)) % 4);
  return { x: inside(x), y: inside(y) };
};

/** The face tags of a photo where they belong on its restored version, or on the original when there is none. */
export const shownFaceTags = (photo: Pick<Photo, 'faceTags' | 'restoredUrl' | 'restoredFrame'>, original = false): FaceTag[] => {
  const tags = photo.faceTags || [], { restoredFrame } = photo;
  return original || !photo.restoredUrl || !restoredFrame ? tags : tags.map(tag => ({ ...tag, ...toRestored(tag, restoredFrame) }));
};
