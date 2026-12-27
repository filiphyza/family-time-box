import type { FamilyTreeData } from '../types';
import type { FamilyTreeLayout } from './familyTreeLayout';
import type { FanLayout } from './familyFan';

export type Direction = 'up' | 'down' | 'left' | 'right';

const nearest = (ids: string[], x: number, xOf: (id: string) => number | undefined): string | undefined => {
  let best: string | undefined, distance = Infinity;
  for (const id of ids) {
    const position = xOf(id);
    if (position !== undefined && Math.abs(position - x) < distance) { best = id; distance = Math.abs(position - x); }
  }
  return best;
};

/** The person an arrow key leads to in the tree: up to a parent, down to a child, sideways within the row. */
export function treeNeighbour(tree: FamilyTreeData, layout: FamilyTreeLayout, id: string, direction: Direction): string | undefined {
  const nodes = new Map(layout.nodes.map(node => [node.id, node]));
  const from = nodes.get(id);
  if (!from) return undefined;
  if (direction === 'up') return nearest(tree.families.filter(family => family.childIds.includes(id)).flatMap(family => family.parentIds), from.x, other => nodes.get(other)?.x);
  if (direction === 'down') return nearest(tree.families.filter(family => family.parentIds.includes(id)).flatMap(family => family.childIds), from.x, other => nodes.get(other)?.x);
  const row = layout.nodes.filter(node => node.y === from.y).sort((a, b) => a.x - b.x);
  return row[row.findIndex(node => node.id === id) + (direction === 'left' ? -1 : 1)]?.id;
}

/** The same for the fan chart, where parents lie outward: up is a parent, down a child, sideways the same ring or the middle. */
export function fanNeighbour(layout: FanLayout, rootId: string, id: string, direction: Direction): string | undefined {
  const known = layout.segments.filter(segment => segment.personId);
  const inCore = layout.core.findIndex(cell => cell.personId === id);
  // Every child in the middle leads to the starting person; the couple's ring points only at the first child.
  if (direction === 'up') return inCore >= 0 && known.some(segment => segment.generation === 0) ? rootId : known.find(segment => segment.childId === id)?.personId ?? undefined;
  if (inCore >= 0) return direction === 'down' ? undefined : layout.core[inCore + (direction === 'left' ? -1 : 1)]?.personId;
  const from = known.find(segment => segment.personId === id);
  if (!from) return undefined;
  if (direction === 'down') return from.childId;
  const ring = known.filter(segment => segment.generation === from.generation).sort((a, b) => a.startAngle - b.startAngle);
  return ring[ring.indexOf(from) + (direction === 'left' ? -1 : 1)]?.personId ?? undefined;
}
