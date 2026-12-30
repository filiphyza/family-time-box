import type { FilterState, MissingDetail } from '../types';
import { locationKey } from './locations';
import { searchMatcher } from './textSearch';

/** What the search box and the filters look at, for photos and documents alike. */
export interface Filterable { texts: unknown[]; personKeys: string[]; location?: string; date?: string; needsRescan?: boolean }

/** What a photo can be without, in the order it is listed and written in the address. */
export const MISSING_DETAILS: readonly MissingDetail[] = ['date', 'place', 'person'];

const yearOf = (date?: string) => Number(/^(\d{4})/.exec(date || '')?.[1]) || 0;
const lacks = ({ personKeys, location, date }: Filterable, detail: MissingDetail) =>
  detail === 'date' ? !yearOf(date) : detail === 'place' ? !location?.trim() : !personKeys.length;

export const emptyFilters = (): FilterState => ({ searchTerm: '', people: [], locations: [], startDate: '', endDate: '' });

/** Whether anything is searched for or filtered by. */
export const hasFilters = ({ searchTerm, people, locations, startDate, endDate, rescan, missing }: FilterState) =>
  Boolean(searchTerm || people.length || locations.length || startDate || endDate || rescan || missing?.length);

export const filterArchive = <T>(items: T[], filters: FilterState, describe: (item: T) => Filterable): T[] => {
  const matches = searchMatcher(filters.searchTerm);
  const people = new Set(filters.people);
  const places = new Set(filters.locations.map(locationKey));
  const fromYear = /^\d{4}$/.test(filters.startDate) ? Number(filters.startDate) : null;
  const toYear = /^\d{4}$/.test(filters.endDate) ? Number(filters.endDate) : null;
  return items.filter(item => {
    const described = describe(item);
    const { texts, personKeys, location, date, needsRescan } = described;
    if (filters.rescan && !needsRescan) return false;
    // Several missing details: an item matches when it lacks any of them.
    if (filters.missing?.length && !filters.missing.some(detail => lacks(described, detail))) return false;
    if (!matches(...(texts as (string | undefined)[]))) return false;
    // Several people or places: an item matches when it has any of them.
    if (people.size && !personKeys.some(key => people.has(key))) return false;
    if (places.size && !(location && places.has(locationKey(location)))) return false;
    // Year range: undated items drop out once a bound is set.
    if (fromYear === null && toYear === null) return true;
    const year = yearOf(date);
    return !!year && (fromYear === null || year >= fromYear) && (toYear === null || year <= toYear);
  });
};

/** "1961–1988", or one year, or nothing when no date is known. */
export const yearSpan = (dates: (string | undefined)[]): string => {
  const years = dates.map(yearOf).filter(Boolean);
  if (!years.length) return '';
  const first = Math.min(...years), last = Math.max(...years);
  return first === last ? `${first}` : `${first}–${last}`;
};
