import type { FilterState, MissingDetail } from '../types';
import { emptyFilters } from './archiveFilters';
import { locationKey } from './locations';

/** Search and filters as the address has them: ids of the chosen options, never their names. */
export interface FilterIds { q: string; people: string[]; places: string[]; from: string; to: string; rescan?: boolean; missing?: MissingDetail[] }

/** A family group as filter options: `members` are person keys. */
export interface FilterGroup { key: string; members: string[] }
export interface FilterOptions {
  people: string[]; // person keys on offer: `id:<tree id>` or `name:<name>`
  places: string[];
  /** Who sees the family groups on offer, and the groups as someone else sees them (empty: not in the tree). */
  viewerId?: string;
  groupsOf: (viewerId: string) => FilterGroup[];
}

/** A short, always equal code for a text that has no id of its own (cyrb53, 53 bits). */
export const shortId = (text: string): string => {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
};

/** The photos of one upload have nothing in common but the time it took: from the first to the last one saved. */
export interface UploadTime { from: number; to: number }
export const uploadId = ({ from, to }: UploadTime): string => `${from.toString(36)}-${to.toString(36)}`;
export const uploadFromId = (id: string): UploadTime | null => {
  const [, from, to] = /^([0-9a-z]{1,9})-([0-9a-z]{1,9})$/.exec(id) || [];
  return from ? { from: parseInt(from, 36), to: parseInt(to, 36) } : null;
};

const personId = (key: string) => key.startsWith('id:') ? key.slice(3) : `~${shortId(key)}`;
const placeId = (place: string) => shortId(locationKey(place));
const YEAR = /^\d{4}$/;

/** Undefined when nothing is searched for or filtered by. */
export const filterIds = (filters: FilterState, { viewerId, groupsOf }: Pick<FilterOptions, 'viewerId' | 'groupsOf'>): FilterIds | undefined => {
  const chosen = new Set(filters.people), left = new Set(filters.people);
  const people: string[] = [];
  // Whole family groups go by their name: they can have hundreds of members.
  const groups = viewerId && chosen.size > 1 ? groupsOf(viewerId).filter(({ members }) => members.length > 1 && members.every(key => chosen.has(key))) : [];
  for (const { key, members } of groups.sort((a, b) => b.members.length - a.members.length)) {
    if (!members.some(member => left.has(member))) continue;
    people.push(`@${key}.${viewerId}`);
    for (const member of members) left.delete(member);
  }
  people.push(...[...left].map(personId));
  const year = (value: string) => YEAR.test(value) ? value : ''; // half-typed years do not filter
  const ids = { q: filters.searchTerm, people, places: [...new Set(filters.locations.map(placeId))], from: year(filters.startDate), to: year(filters.endDate), ...(filters.rescan ? { rescan: true } : {}), ...(filters.missing?.length ? { missing: filters.missing } : {}) };
  return ids.q || people.length || ids.places.length || ids.from || ids.to || ids.rescan || ids.missing ? ids : undefined;
};

/** `missing`: something in the address is no longer an option, and was left out. */
export const filtersFromIds = (ids: FilterIds | undefined, options: FilterOptions): { filters: FilterState; missing: boolean } => {
  if (!ids) return { filters: emptyFilters(), missing: false };
  let missing = false;
  const peopleById = new Map(ids.people.length ? options.people.map(key => [personId(key), key]) : []);
  const placesById = new Map(ids.places.length ? options.places.map(place => [placeId(place), place]) : []);
  const people = ids.people.flatMap(id => {
    const [, group, viewer] = /^@([^.]+)\.(.+)$/.exec(id) || [];
    const found = group ? options.groupsOf(viewer).find(({ key }) => key === group)?.members : peopleById.has(id) ? [peopleById.get(id)!] : undefined;
    if (!found) missing = true;
    return found || [];
  });
  const locations = ids.places.flatMap(id => { const place = placesById.get(id); if (!place) missing = true; return place ? [place] : []; });
  return { filters: { searchTerm: ids.q, people: [...new Set(people)], locations, startDate: ids.from, endDate: ids.to, ...(ids.rescan ? { rescan: true } : {}), ...(ids.missing ? { missing: ids.missing } : {}) }, missing };
};
