import type { ScanMatch } from '../types';
import { inside, intoFrame, outOfFrame, type Point } from './restoredFrame';

// Moves positions between two scans of one print that were lined up. All values are percentages.

/** Lining up may place a scan this far over the edge of the other, so a point there still belongs to the picture. */
const OVERHANG = 3;

/** Null when the point lies outside the other scan. */
export const placePoint = (point: Point, { outer, frame }: ScanMatch, from: 'first' | 'second'): Point | null => {
  const { x, y } = from === outer ? intoFrame(point, frame) : outOfFrame(point, frame);
  return [x, y].every(value => value >= -OVERHANG && value <= 100 + OVERHANG) ? { x: inside(x), y: inside(y) } : null;
};

/** The same match with the two scans swapped: for when the second photo is the one that is kept. Only the match: the rest of a DuplicateMatch describes one of the photos. */
export const flipMatch = ({ similarity, outer, frame }: ScanMatch): ScanMatch => ({ similarity, outer: outer === 'first' ? 'second' : 'first', frame });
