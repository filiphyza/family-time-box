import type { FamilyTreeData } from '../types';

// Fan chart ("vejár"): the starting person's children in the middle, the couple around them, and the direct
// ancestors of both outward, one ring per generation, as on a printed genealogical wheel. Without children
// the couple shares the middle; without a spouse the wheel belongs to the starting person alone. Siblings
// and other relatives are left out. The starting person's side is on the left, the spouse's on the right;
// each grandparent's line keeps its own colour outward. Angles follow how many ancestors are known, so a
// richly researched line gets more room, and a missing parent shows as a small "?" slot (a place to add them).

export type FanLineage = 'paternal' | 'maternal' | 'spouse-paternal' | 'spouse-maternal' | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
export interface FanCell {
  personId: string;
  startAngle: number;
  endAngle: number;
  path: string;
  center: { x: number; y: number };
}
export interface FanSegment {
  key: string; // Path from the couple ("me", "me0", "spouse01", …): a person can appear twice when cousins married.
  personId: string | null; // null = unknown parent slot.
  childId: string; // The person this slot is a parent of (for the couple's ring, their first child).
  generation: number; // 0 = the couple around their children, 1 = parents, 2 = grandparents, …
  startAngle: number;
  endAngle: number;
  innerRadius: number;
  outerRadius: number;
  lineage: FanLineage | null; // null for the couple itself.
  path: string;
  center: { x: number; y: number }; // Middle of the segment, for centring the view on a person.
}
export interface FanLayout {
  core: FanCell[]; // The middle circle: children, or the couple, or the starting person alone.
  segments: FanSegment[];
  centerRadius: number;
  radius: number;
  generations: number;
}

export const FAN_CENTER_RADIUS = 84;
export const FAN_MAX_GENERATIONS = 12;
const STUB_WEIGHT = 0.35; // Room for an unknown parent slot, relative to one known ancestor.
const STUB_GENERATIONS = 5; // Unknown slots are drawn only in the first few rings.
const MIN_SIDE_SHARE = 1 / 3; // Neither the starting person's nor the spouse's side is squeezed below this.
const RING_GAP = 2;
const COUPLE_RING_WIDTH = 60;

const fanCenterRadius = (cells: number) => cells <= 1 ? FAN_CENTER_RADIUS : Math.min(170, 80 + cells * 14);
export const fanRingWidth = (generation: number) => generation <= 0 ? COUPLE_RING_WIDTH : Math.max(46, 104 - generation * 9);
// Angle 0 points up and grows clockwise; the wheel starts at the bottom (π) so the father's side is on the left.
export const fanPoint = (radius: number, angle: number) => ({ x: radius * Math.sin(angle), y: -radius * Math.cos(angle) });
const round = (value: number) => Math.round(value * 100) / 100;
export function fanArcPath(innerRadius: number, outerRadius: number, startAngle: number, endAngle: number) {
  // A full ring (single ancestor line) is drawn as two halves so the arc command stays valid.
  if (endAngle - startAngle >= Math.PI * 2 - 1e-6) {
    const mid = startAngle + Math.PI;
    return `${fanArcPath(innerRadius, outerRadius, startAngle, mid)} ${fanArcPath(innerRadius, outerRadius, mid, endAngle)}`;
  }
  const large = endAngle - startAngle > Math.PI ? 1 : 0;
  const a = fanPoint(outerRadius, startAngle), b = fanPoint(outerRadius, endAngle), c = fanPoint(innerRadius, endAngle), d = fanPoint(innerRadius, startAngle);
  return `M${round(a.x)},${round(a.y)}A${outerRadius},${outerRadius} 0 ${large} 1 ${round(b.x)},${round(b.y)}L${round(c.x)},${round(c.y)}A${innerRadius},${innerRadius} 0 ${large} 0 ${round(d.x)},${round(d.y)}Z`;
}

/** Parents of a person as [father slot, mother slot]; either may be null when unknown. */
export function fanParents(tree: FamilyTreeData): (id: string) => [string | null, string | null] {
  const people = new Map(tree.people.map(person => [person.id, person]));
  const byChild = new Map<string, string[]>();
  for (const family of tree.families) for (const child of family.childIds) {
    if (!byChild.has(child)) byChild.set(child, family.parentIds.filter(id => people.has(id)));
  }
  return id => {
    const parents = byChild.get(id) || [];
    const gender = (parent: string) => people.get(parent)?.relationshipGender;
    // Same rule as the tree's branch colours: recorded gender first, then the order parents were added.
    let father = parents.find(parent => gender(parent) === 'male') ?? null;
    let mother = parents.find(parent => gender(parent) === 'female' && parent !== father) ?? null;
    for (const parent of parents) {
      if (parent === father || parent === mother) continue;
      if (!father && gender(parent) !== 'female') father = parent;
      else if (!mother) mother = parent;
      else if (!father) father = parent;
    }
    return [father, mother];
  };
}

/** The starting person's partner and children; children by age when every birth year is known. */
function fanHousehold(tree: FamilyTreeData, rootId: string) {
  const people = new Map(tree.people.map(person => [person.id, person]));
  const families = tree.families.filter(family => family.parentIds.includes(rootId));
  const spouseId = families.flatMap(family => family.parentIds).find(id => id !== rootId && people.has(id)) ?? null;
  const children = [...new Set(families.flatMap(family => family.childIds))].filter(id => people.has(id) && id !== rootId && id !== spouseId);
  const born = (id: string) => people.get(id)!.birthDate ?? '';
  if (children.every(id => /^\d{4}/.test(born(id)))) children.sort((a, b) => born(a) < born(b) ? -1 : born(a) > born(b) ? 1 : 0);
  return { spouseId, children };
}

function fanCoreCell(personId: string, radius: number, startAngle: number, endAngle: number, cells: number): FanCell {
  if (cells === 1) return { personId, startAngle, endAngle, path: fanArcPath(0, radius, startAngle, endAngle), center: { x: 0, y: 0 } };
  const a = fanPoint(radius, startAngle), b = fanPoint(radius, endAngle);
  // A narrow slice has its room further out; halves (and a couple's wider side) nearer the middle.
  const reach = cells > 2 ? 0.64 : endAngle - startAngle < Math.PI - 0.2 ? 0.58 : 0.48;
  return {
    personId, startAngle, endAngle, center: fanPoint(radius * reach, (startAngle + endAngle) / 2),
    path: `M0,0L${round(a.x)},${round(a.y)}A${radius},${radius} 0 ${endAngle - startAngle > Math.PI ? 1 : 0} 1 ${round(b.x)},${round(b.y)}Z`,
  };
}

export function layoutFamilyFan(tree: FamilyTreeData, maxGenerations = FAN_MAX_GENERATIONS): FanLayout {
  const rootId = tree.rootId && tree.people.some(person => person.id === tree.rootId) ? tree.rootId : null;
  const segments: FanSegment[] = [];
  if (!rootId) return { core: [], segments, centerRadius: FAN_CENTER_RADIUS, radius: FAN_CENTER_RADIUS, generations: 0 };
  const { spouseId, children } = fanHousehold(tree, rootId);
  const partners = spouseId ? [rootId, spouseId] : [rootId];
  const centerRadius = fanCenterRadius((children.length ? children : partners).length);
  // Ring 0 holds the couple and exists only around children; parents follow from ring 1.
  const innerRadiusOf = (generation: number) => {
    let radius = centerRadius + RING_GAP;
    for (let ring = children.length ? 0 : 1; ring < generation; ring++) radius += fanRingWidth(ring);
    return radius;
  };
  const parentsOf = fanParents(tree);
  // A person is never their own ancestor; a broken tree with a loop simply stops there.
  const weight = (id: string, generation: number, path: Set<string>): number => {
    if (generation >= maxGenerations) return 1;
    let total = 0;
    for (const parent of parentsOf(id)) {
      if (parent && !path.has(parent)) total += weight(parent, generation + 1, new Set(path).add(parent));
      else if (!parent && generation < STUB_GENERATIONS) total += STUB_WEIGHT;
    }
    return Math.max(total, 1);
  };
  const addSegment = (segment: Pick<FanSegment, 'key' | 'personId' | 'childId' | 'generation' | 'startAngle' | 'endAngle' | 'lineage'>) => {
    const { generation, startAngle, endAngle } = segment;
    const innerRadius = innerRadiusOf(generation), outerRadius = innerRadius + fanRingWidth(generation) - RING_GAP;
    segments.push({ ...segment, innerRadius, outerRadius, path: fanArcPath(innerRadius, outerRadius, startAngle, endAngle), center: fanPoint((innerRadius + outerRadius) / 2, (startAngle + endAngle) / 2) });
  };
  const place = (id: string, generation: number, startAngle: number, endAngle: number, key: string, side: number, lineage: FanLineage | null, path: Set<string>) => {
    if (generation >= maxGenerations) return;
    const slots = parentsOf(id).map((parent, slot) => {
      const usable = parent && !path.has(parent) ? parent : null;
      const share = usable ? weight(usable, generation + 1, new Set(path).add(usable)) : generation + 1 <= STUB_GENERATIONS ? STUB_WEIGHT : 0;
      return { parent: usable, slot, share };
    });
    const total = slots.reduce((sum, slot) => sum + slot.share, 0);
    if (!total) return;
    let angle = startAngle;
    for (const { parent, slot, share } of slots) {
      if (!share) continue;
      const next = angle + (endAngle - startAngle) * share / total;
      const parentKey = key + slot;
      const nextLineage: FanLineage = generation === 0 ? (['paternal', 'maternal', 'spouse-paternal', 'spouse-maternal'] as const)[side * 2 + slot]
        : generation === 1 ? (side * 4 + (String(lineage).endsWith('maternal') ? 2 : 0) + slot) as FanLineage : lineage!;
      addSegment({ key: parentKey, personId: parent, childId: id, generation: generation + 1, startAngle: angle, endAngle: next, lineage: nextLineage });
      if (parent) place(parent, generation + 1, angle, next, parentKey, side, nextLineage, new Set(path).add(parent));
      angle = next;
    }
  };

  // Alone, the wheel starts at the bottom, so the father's side is on the left. A couple's two sides are
  // centred on the horizontal axis, so left and right stay true when one needs more room than the other.
  const paths = partners.map(id => new Set([id, ...children]));
  let sides = [{ id: rootId, startAngle: Math.PI, endAngle: Math.PI * 3 }];
  if (spouseId) {
    const [own, theirs] = partners.map((id, side) => weight(id, 0, paths[side]));
    const share = Math.min(1 - MIN_SIDE_SHARE, Math.max(MIN_SIDE_SHARE, own / (own + theirs)));
    const startAngle = Math.PI * (1.5 - share), middle = startAngle + Math.PI * 2 * share;
    sides = [{ id: rootId, startAngle, endAngle: middle }, { id: spouseId, startAngle: middle, endAngle: startAngle + Math.PI * 2 }];
  }
  sides.forEach(({ id, startAngle, endAngle }, side) => {
    const key = side ? 'spouse' : 'me';
    if (children.length) addSegment({ key, personId: id, childId: children[0], generation: 0, startAngle, endAngle, lineage: null });
    place(id, 0, startAngle, endAngle, key, side, null, paths[side]);
  });

  // Two children sit left and right; more go clockwise with the first at the top.
  const step = Math.PI * 2 / Math.max(1, children.length);
  const firstAngle = children.length > 2 ? -step / 2 : Math.PI;
  const core = children.length
    ? children.map((id, index) => fanCoreCell(id, centerRadius, firstAngle + index * step, firstAngle + (index + 1) * step, children.length))
    : sides.map(({ id, startAngle, endAngle }) => fanCoreCell(id, centerRadius, startAngle, endAngle, sides.length));
  const generations = segments.reduce((max, segment) => Math.max(max, segment.generation), 0);
  const radius = segments.reduce((max, segment) => Math.max(max, segment.outerRadius), centerRadius);
  return { core, segments, centerRadius, radius, generations };
}

export interface FanLabel {
  radial: boolean; // Runs along the radius instead of following the ring.
  size: number; // Of the name; years are smaller by FAN_YEARS_SCALE.
  lines: { text: string; y: number; years?: true }[];
}
export const FAN_YEARS_SCALE = 0.8;
const LETTER = 0.48; // Average width of a letter in the display font, in ems.
const LETTER_ROOM = 0.52 / LETTER; // fitFanLabel counts wider letters.
const LINE = 1.12;
const SMALLEST_NAME = 2.6; // Below this a name is shortened instead; the fan zooms in to 600 %.

/** Largest letters of a ring: smaller and smaller outward. */
export const fanFontSize = (generation: number) => Math.max(1, 16 * 0.9 ** Math.max(0, generation - 1));

/** The name on one line, or on two of as equal length as its words allow. */
function nameLines(name: string): string[][] {
  const words = name.split(' ');
  if (words.length < 2) return [[name]];
  const splits = words.slice(1).map((_, index) => [words.slice(0, index + 1).join(' '), words.slice(index + 1).join(' ')]);
  const longest = (lines: string[]) => Math.max(...lines.map(line => line.length));
  return [[name], splits.reduce((best, split) => longest(split) < longest(best) ? split : best)];
}

/**
 * How a name fits its cell: along the ring or along the radius, on one line or two, with the years when they
 * cost little. The whole name in the largest letters wins; null when the cell has no room for any text.
 */
export function fanLabel(segment: Pick<FanSegment, 'generation' | 'innerRadius' | 'outerRadius' | 'startAngle' | 'endAngle'>, name: string, years: string): FanLabel | null {
  const thickness = segment.outerRadius - segment.innerRadius, radius = (segment.innerRadius + segment.outerRadius) / 2;
  const arc = radius * Math.min(segment.endAngle - segment.startAngle, Math.PI * 0.9);
  const cap = fanFontSize(segment.generation);
  let best: { score: number; radial: boolean; size: number; names: string[]; years: boolean } | null = null;
  for (const radial of [false, true]) {
    const along = (radial ? thickness : arc) * 0.92 - 1, across = (radial ? arc : thickness) * 0.9;
    for (const names of nameLines(name)) for (const withYears of years ? [true, false] : [false]) {
      const letters = Math.max(...names.map(line => line.length), withYears ? years.length * FAN_YEARS_SCALE : 0);
      const height = names.length * LINE + (withYears ? FAN_YEARS_SCALE * LINE : 0);
      let size = Math.min(cap, along / (letters * LETTER), across / height);
      // Straight text on a curved ring needs extra height at its ends.
      if (!radial) while (size > 1 && size * height + (size * letters * LETTER / 2) ** 2 / (2 * radius) > across) size *= 0.96;
      const score = size * (withYears ? 1.25 : 1) * (names.length === 1 ? 1.1 : 1) * (radial ? 1 : 1.1);
      if (size > 0 && (!best || score > best.score)) best = { score, radial, size, names, years: withYears };
    }
  }
  if (!best) return null;
  if (best.size < SMALLEST_NAME) {
    const radial = thickness > arc, along = (radial ? thickness : arc) * 0.92 - 1, across = (radial ? arc : thickness) * 0.9;
    const size = Math.min(cap, SMALLEST_NAME, across / LINE);
    const fitted = size >= 2 ? fitFanLabel(name, along * LETTER_ROOM, size) : '';
    if (!fitted) return null;
    best = { score: 0, radial, size, names: [fitted], years: false };
  }
  const { radial, size, names } = best;
  const total = size * (names.length * LINE + (best.years ? FAN_YEARS_SCALE * LINE : 0));
  // Baselines, counted from the middle of the block.
  const lines: FanLabel['lines'] = names.map((text, index) => ({ text, y: -total / 2 + size * (index * LINE + 0.88) }));
  if (best.years) lines.push({ text: years, y: total / 2 - size * FAN_YEARS_SCALE * 0.26, years: true });
  return { radial, size, lines };
}

/** Rough text fitting for SVG labels without measuring: about half an em per character. */
export function fitFanLabel(text: string, length: number, fontSize: number) {
  const max = Math.floor(length / (fontSize * 0.52));
  if (max < 2) return '';
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}
