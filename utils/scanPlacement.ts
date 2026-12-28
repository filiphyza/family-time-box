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

/** The box around a face, as the background recognition saves it: its corner and its size. */
export interface FaceBox extends Point { width: number; height: number }
export const middleOf = ({ x, y, width, height }: FaceBox): Point => ({ x: x + width / 2, y: y + height / 2 });
export const holds = ({ x, y, width, height }: FaceBox, point: Point) => point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;

/** Null when the middle of the box lies outside the other scan. */
export const placeBox = (box: FaceBox, match: ScanMatch, from: 'first' | 'second'): FaceBox | null => {
  const middle = placePoint(middleOf(box), match, from);
  if (!middle) return null;
  const [one, other] = [box, { x: box.x + box.width, y: box.y + box.height }].map(corner => from === match.outer ? intoFrame(corner, match.frame) : outOfFrame(corner, match.frame));
  const width = Math.abs(one.x - other.x), height = Math.abs(one.y - other.y);
  return { x: middle.x - width / 2, y: middle.y - height / 2, width, height };
};

/** The faces found on either scan, placed on both, each once: the `count` largest from left to right. */
export const faceSpots = (first: FaceBox[], second: FaceBox[], match: ScanMatch, count = 6): { first: FaceBox; second: FaceBox }[] => {
  const spots = first.flatMap(box => { const there = placeBox(box, match, 'first'); return there ? [{ first: box, second: there }] : []; });
  for (const box of second) {
    const there = placeBox(box, match, 'second');
    if (there && !spots.some(spot => holds(spot.first, middleOf(there)) || holds(there, middleOf(spot.first)))) spots.push({ first: there, second: box });
  }
  const area = ({ first: { width, height } }: { first: FaceBox }) => width * height;
  return spots.sort((a, b) => area(b) - area(a)).slice(0, count).sort((a, b) => a.first.x - b.first.x);
};

/** The same match with the two scans swapped: for when the second photo is the one that is kept. Only the match: the rest of a DuplicateMatch describes one of the photos. */
export const flipMatch = ({ similarity, outer, frame }: ScanMatch): ScanMatch => ({ similarity, outer: outer === 'first' ? 'second' : 'first', frame });
