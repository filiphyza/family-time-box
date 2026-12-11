import type { FamilyTreeData } from '../types';

// Fan chart ("vejár"): the starting person in the middle and only their direct ancestors around them,
// one ring per generation, as on a printed genealogical wheel. Siblings, spouses, children and other
// relatives are left out. Father's side on the left, mother's on the right; each grandparent's line
// keeps its own colour outward. Angles follow how many ancestors are known, so a richly researched
// line gets more room, and a missing parent shows as a small "?" slot (a place to add them).

export type FanLineage = 'paternal' | 'maternal' | 0 | 1 | 2 | 3;
export interface FanSegment {
  key: string; // Path from the root ("0", "01", …): a person can appear twice when cousins married.
  personId: string | null; // null = unknown parent slot.
  childId: string; // The person this slot is a parent of.
  generation: number; // 1 = parents, 2 = grandparents, …
  startAngle: number;
  endAngle: number;
  innerRadius: number;
  outerRadius: number;
  lineage: FanLineage;
  path: string;
  center: { x: number; y: number }; // Middle of the segment, for centring the view on a person.
}
export interface FanLayout {
  segments: FanSegment[];
  centerRadius: number;
  radius: number;
  generations: number;
}

export const FAN_CENTER_RADIUS = 84;
export const FAN_MAX_GENERATIONS = 12;
const STUB_WEIGHT = 0.35; // Room for an unknown parent slot, relative to one known ancestor.
const STUB_GENERATIONS = 5; // Unknown slots are drawn only in the first few rings.
const RING_GAP = 2;

export const fanRingWidth = (generation: number) => generation <= 0 ? 0 : Math.max(38, 104 - generation * 9);
export const fanInnerRadius = (generation: number) => {
  if (generation <= 0) return 0;
  let radius = FAN_CENTER_RADIUS + RING_GAP;
  for (let ring = 1; ring < generation; ring++) radius += fanRingWidth(ring);
  return radius;
};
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

export function layoutFamilyFan(tree: FamilyTreeData, maxGenerations = FAN_MAX_GENERATIONS): FanLayout {
  const rootId = tree.rootId && tree.people.some(person => person.id === tree.rootId) ? tree.rootId : null;
  const segments: FanSegment[] = [];
  if (!rootId) return { segments, centerRadius: FAN_CENTER_RADIUS, radius: FAN_CENTER_RADIUS, generations: 0 };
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
  const place = (id: string, generation: number, startAngle: number, endAngle: number, key: string, lineage: FanLineage | null, path: Set<string>) => {
    if (generation >= maxGenerations) return;
    const slots = parentsOf(id).map((parent, slot) => {
      const usable = parent && !path.has(parent) ? parent : null;
      const share = usable ? weight(usable, generation + 1, new Set(path).add(usable)) : generation + 1 <= STUB_GENERATIONS ? STUB_WEIGHT : 0;
      return { parent: usable, slot, share };
    });
    const total = slots.reduce((sum, slot) => sum + slot.share, 0);
    if (!total) return;
    const innerRadius = fanInnerRadius(generation + 1), outerRadius = innerRadius + fanRingWidth(generation + 1) - RING_GAP;
    let angle = startAngle;
    for (const { parent, slot, share } of slots) {
      if (!share) continue;
      const next = angle + (endAngle - startAngle) * share / total;
      const childKey = key + slot;
      const nextLineage: FanLineage = generation === 0 ? (slot === 0 ? 'paternal' : 'maternal')
        : generation === 1 ? ((lineage === 'maternal' ? 2 : 0) + slot) as FanLineage : lineage!;
      const middle = (angle + next) / 2;
      segments.push({ key: childKey, personId: parent, childId: id, generation: generation + 1, startAngle: angle, endAngle: next, innerRadius, outerRadius, lineage: nextLineage, path: fanArcPath(innerRadius, outerRadius, angle, next), center: fanPoint((innerRadius + outerRadius) / 2, middle) });
      if (parent) place(parent, generation + 1, angle, next, childKey, nextLineage, new Set(path).add(parent));
      angle = next;
    }
  };
  place(rootId, 0, Math.PI, Math.PI * 3, '', null, new Set([rootId]));
  const generations = segments.reduce((max, segment) => Math.max(max, segment.generation), 0);
  const radius = segments.reduce((max, segment) => Math.max(max, segment.outerRadius), FAN_CENTER_RADIUS);
  return { segments, centerRadius: FAN_CENTER_RADIUS, radius, generations };
}

/** Lifespan in years only, as on a printed wheel: "1890–1962", "b. 1989", "† 1944". */
export function fanYears(birthDate: string | undefined, deathDate: string | undefined, language: 'en' | 'sk') {
  const year = (value?: string) => /^\d{4}/.exec(value || '')?.[0] || '';
  const birth = year(birthDate), death = year(deathDate);
  if (birth && death) return `${birth}–${death}`;
  if (birth) return `${language === 'sk' ? 'nar.' : 'b.'} ${birth}`;
  if (death) return `† ${death}`;
  return '';
}

/** Rough text fitting for SVG labels without measuring: about half an em per character. */
export function fitFanLabel(text: string, length: number, fontSize: number) {
  const max = Math.floor(length / (fontSize * 0.52));
  if (max < 2) return '';
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}
