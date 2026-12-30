import { MISSING_DETAILS } from './archiveFilters';
import type { FilterIds } from './filterIds';

export type SettingsTab = 'general' | 'people' | 'history' | 'storage';

/** What the app shows, as its address says it. Ids and modes only; see docs/superpowers/specs/2026-12-28-addresses-design.md. */
export interface Route {
  page: 'photos' | 'documents' | 'tree' | 'upload';
  photo?: string;
  series?: string;
  document?: string;
  /** Which page of the document, from 1. */
  p?: number;
  person?: string;
  edit?: boolean;
  mode?: 'play' | 'review'; // of an open photo
  add?: boolean; // adding a document
  chart?: 'tree' | 'fan';
  settings?: SettingsTab;
  filters?: FilterIds;
  /** Only the photos of one upload; see uploadId. */
  uploaded?: string;
  /** Comparing the likely duplicates, over the gallery. */
  duplicates?: boolean;
}

const PAGES = ['photos', 'documents', 'tree', 'upload'] as const;
const TABS = ['general', 'people', 'history', 'storage'] as const;
const oneOf = <T extends string>(values: readonly T[], value: string | null): T | undefined => values.find(item => item === value);
const YEAR = /^\d{4}$/;

/** Null when the address says nothing about what to show, also when it only has parameters of others (a sign-in link). */
export const parseRoute = (search: string): Route | null => {
  const params = new URLSearchParams(search);
  const id = (name: string) => params.get(name)?.trim() || undefined;
  const list = (name: string) => [...new Set((params.get(name) || '').split(',').map(item => item.trim()).filter(Boolean))];
  const photo = id('photo'), series = id('series'), document = id('document'), person = id('person');
  const named = oneOf(PAGES, params.get('page')), settings = oneOf(TABS, params.get('settings'));
  const year = (name: string) => YEAR.test(params.get(name) || '') ? params.get(name)! : '';
  const filters: FilterIds = { q: params.get('q') || '', people: list('people'), places: list('places'), from: year('from'), to: year('to') };
  const rescan = params.has('rescan'), missing = MISSING_DETAILS.filter(detail => list('missing').includes(detail)); // of photos only
  const filtered = Boolean(filters.q || filters.people.length || filters.places.length || filters.from || filters.to);
  const uploaded = id('uploaded'), duplicates = params.has('duplicates');
  if (!named && !photo && !series && !document && !person && !settings && !filtered && !rescan && !missing.length && !uploaded && !duplicates) return null;

  const page = photo || series ? 'photos' : document ? 'documents' : person ? 'tree' : named || 'photos';
  const route: Route = { page };
  if (settings) route.settings = settings;
  if (filtered && (page === 'photos' || page === 'documents')) route.filters = filters;
  if (page === 'photos') {
    if (rescan || missing.length) route.filters = { ...filters, ...(rescan ? { rescan } : {}), ...(missing.length ? { missing } : {}) };
    if (uploaded) route.uploaded = uploaded;
    if (series) route.series = series;
    if (photo) { route.photo = photo; route.mode = params.has('play') ? 'play' : params.has('review') ? 'review' : undefined; }
    else if (duplicates) route.duplicates = true;
  } else if (page === 'documents') {
    if (document) { route.document = document; route.p = Math.max(1, Math.floor(Number(params.get('p'))) || 1); }
    else if (params.has('add')) route.add = true;
  } else if (page === 'tree') {
    if (person) route.person = person;
    route.chart = oneOf(['tree', 'fan'] as const, params.get('chart'));
  }
  if (params.has('edit') && page !== 'upload' && !route.mode) route.edit = true;
  return route;
};

// Commas and the marks of filter ids are fine in a query and keep the address readable.
const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+').replace(/%2C/g, ',').replace(/%40/g, '@');

/** The query of an address, with its "?". */
export const formatRoute = (route: Route): string => {
  const { page, photo, series, document, p, person, edit, mode, add, chart, settings, filters, uploaded, duplicates } = route;
  const parts: string[] = [];
  const put = (name: string, value?: string) => { if (value) parts.push(`${name}=${encode(value)}`); };
  if (!photo && !series && !document && !person) put('page', page);
  put('series', series); put('photo', photo); put('document', document); put('person', person);
  if (document && p && p > 1) put('p', String(p));
  if (add) parts.push('add');
  if (mode && photo) parts.push(mode);
  else if (edit) parts.push('edit');
  if (duplicates) parts.push('duplicates');
  if (page === 'tree') put('chart', chart);
  if (page === 'photos') put('uploaded', uploaded);
  if (filters) { put('q', filters.q); put('people', filters.people.join(',')); put('places', filters.places.join(',')); put('from', filters.from); put('to', filters.to); put('missing', filters.missing?.join(',')); if (filters.rescan) parts.push('rescan'); }
  put('settings', settings);
  return `?${parts.join('&')}`;
};

/** What lies on top of what: Back takes the last one away. The same levels mean only the address changes. */
export const routeLevels = ({ page, photo, series, document, person, add, duplicates, settings }: Route): string[] => [
  page === 'upload' ? 'photos' : page,
  ...(page === 'upload' ? ['upload'] : []), ...(series ? ['series'] : []),
  ...(photo ? ['photo'] : document ? ['document'] : person ? ['person'] : add ? ['add'] : duplicates ? ['duplicates'] : []),
  ...(settings ? ['settings'] : []),
];
