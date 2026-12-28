import type { ScanMatch } from '../types';
import { turn } from './restoredFrame';

// Moves positions between two scans of one print that were lined up. All values are percentages.

interface Point { x: number; y: number }

/** Null when the point lies outside the other scan. */
export const placePoint = (point: Point, { outer, frame }: ScanMatch, from: 'first' | 'second'): Point | null => {
  const turns = frame.turns ?? 0;
  let placed: Point;
  if (from === outer) {
    const { x, y } = turn(point, turns);
    placed = { x: (x - frame.x) / frame.width * 100, y: (y - frame.y) / frame.height * 100 };
  } else placed = turn({ x: frame.x + point.x / 100 * frame.width, y: frame.y + point.y / 100 * frame.height }, (4 - turns) % 4);
  return [placed.x, placed.y].every(value => value >= 0 && value <= 100) ? placed : null;
};

/** The same match with the two scans swapped: for when the second photo is the one that is kept. */
export const flipMatch = (match: ScanMatch): ScanMatch => ({ ...match, outer: match.outer === 'first' ? 'second' : 'first' });
