import type { ArchiveDocument, Correspondent, DocumentPage, FamilyTreeData } from '../../types';
import { isPartialDate } from '../../utils/partialDates';
import { normalizePersonName } from '../../utils/people';
import { idKey, indexPeople, nameKey, resolveCorrespondent } from '../../utils/personDirectory';
import { comparePhotoDates } from '../../utils/photoDates';
import type { FieldPatch, ImageVariant } from './archive';
import { fold, parseDateFilter, personResolver, type PersonResolver } from './queries';

/**
 * Documents (letters, IDs, magazines…) for the connector: pure views and planned changes.
 * Unlike photo suggestions, changes to documents are saved at once, as if typed in the app. An
 * existing value is only replaced when the caller says so (`replace`).
 */

const text = (value: unknown) => typeof value === 'string' ? value : '';
const list = <T>(value: unknown): T[] => Array.isArray(value) ? value : [];

export const toArchiveDocument = (raw: Record<string, unknown>): ArchiveDocument => ({
  ...raw, id: String(raw.id), uploadDate: Number(raw.uploadDate) || 0, name: text(raw.name), date: text(raw.date), location: text(raw.location),
  description: text(raw.description), notes: text(raw.notes),
  pages: list<DocumentPage>(raw.pages), senders: list<Correspondent>(raw.senders), recipients: list<Correspondent>(raw.recipients),
});

export const pageImage = (page: DocumentPage, variant: ImageVariant): string | undefined =>
  variant === 'thumbnail' ? page.thumbnailUrl : variant === 'restored' ? page.restoredUrl : page.originalUrl;

/** How a document is called in results: its name, else the start of its description. */
export const documentTitle = (document: ArchiveDocument) => document.name?.trim() || document.description.trim().slice(0, 80) || document.pages[0]?.fileName || 'unnamed document';

const peopleView = (entries: Correspondent[], resolver: PersonResolver, index: ReturnType<typeof indexPeople>) => entries.map(entry => {
  const person = resolveCorrespondent(entry, index);
  return { name: person.name, label: resolver.label(person), ...(person.personId ? { personId: person.personId } : {}), ...(entry.unconfirmed ? { familyUnsure: true } : {}) };
});

const familyUnsureAbout = (document: ArchiveDocument) => [
  ...(document.unconfirmed?.date && document.date ? ['date'] : []),
  ...(document.unconfirmed?.location && document.location ? ['location'] : []),
];

export const documentDetail = (document: ArchiveDocument, tree: FamilyTreeData) => {
  const resolver = personResolver(tree), index = indexPeople(tree.people);
  const unsure = familyUnsureAbout(document);
  return {
    id: document.id, name: document.name || '', date: document.date || 'unknown', location: document.location,
    authors: peopleView(document.senders, resolver, index), recipients: peopleView(document.recipients, resolver, index),
    description: document.description, notes: document.notes,
    ...(unsure.length ? { familyUnsureAbout: unsure } : {}),
    addedAt: new Date(document.uploadDate).toISOString(),
    pageCount: document.pages.length,
    pages: document.pages.map((page, position) => ({ page: position + 1, fileName: page.fileName, hasRestoredVersion: Boolean(page.restoredUrl) })),
  };
};

export interface DocumentSearch {
  text?: string; person?: string; role?: 'author' | 'recipient'; location?: string; dateFrom?: string; dateTo?: string;
  undated?: boolean; unnamed?: boolean; sort?: 'date' | 'date_desc' | 'uploaded'; limit?: number; offset?: number;
}

export const searchDocuments = (documents: ArchiveDocument[], tree: FamilyTreeData, search: DocumentSearch) => {
  const resolver = personResolver(tree), index = indexPeople(tree.people);
  const from = parseDateFilter(search.dateFrom, 'dateFrom'), to = parseDateFilter(search.dateTo, 'dateTo');
  const words = search.text ? fold(search.text).split(/\s+/).filter(Boolean) : [];
  const location = search.location ? fold(search.location) : '';
  const found = search.person ? resolver.find(search.person) : undefined;
  const personKey = search.person ? (found ? idKey(found.id) : nameKey(search.person)) : '';
  const rangeOf = (document: ArchiveDocument) => isPartialDate(document.date) ? parseDateFilter(document.date, 'date') : null;

  const matches = documents.filter(document => {
    const involved = [...(search.role === 'recipient' ? [] : document.senders), ...(search.role === 'author' ? [] : document.recipients)];
    if (personKey && !involved.some(entry => resolveCorrespondent(entry, index).key === personKey)) return false;
    if (location && !fold(document.location).includes(location)) return false;
    if (search.unnamed !== undefined && search.unnamed !== !document.name?.trim()) return false;
    const range = rangeOf(document);
    if (search.undated !== undefined && search.undated !== !range) return false;
    if ((from || to) && (!range || (from && range[1] < from[0]) || (to && range[0] > to[1]))) return false;
    if (!words.length) return true;
    const people = [...document.senders, ...document.recipients].map(entry => resolver.label(resolveCorrespondent(entry, index)));
    const haystack = fold([document.name, document.description, document.notes, document.location, document.date, ...people, ...document.pages.map(page => page.fileName)].filter(Boolean).join(' '));
    return words.every(word => haystack.includes(word));
  });

  const byDate = (a: ArchiveDocument, b: ArchiveDocument) => comparePhotoDates({ dateOfPhoto: a.date, uploadDate: a.uploadDate }, { dateOfPhoto: b.date, uploadDate: b.uploadDate });
  matches.sort(search.sort === 'uploaded' ? (a, b) => b.uploadDate - a.uploadDate
    : search.sort === 'date_desc' ? (a, b) => Number(!rangeOf(a)) - Number(!rangeOf(b)) || -byDate(a, b) : byDate);
  const limit = Math.min(Math.max(search.limit ?? 25, 1), 100), offset = Math.max(search.offset ?? 0, 0);
  const page = matches.slice(offset, offset + limit);
  return {
    total: matches.length, offset, returned: page.length,
    ...(offset + page.length < matches.length ? { nextOffset: offset + page.length } : {}),
    ...(search.person && !found ? { note: `"${search.person}" is not in the family tree; matched by name only.` } : {}),
    documents: page.map(document => {
      const { pages, addedAt, notes, description, ...rest } = documentDetail(document, tree);
      return { ...rest, description: description.length > 300 ? `${description.slice(0, 299).trimEnd()}…` : description, ...(notes ? { hasNotes: true } : {}) };
    }),
  };
};

// ---------- changes ----------

export const MAX_DOCUMENT_NAME = 200;
export const MAX_DOCUMENT_TEXT = 10_000;

export interface PersonInput { person: string; unconfirmed?: boolean }
export interface DocumentInput {
  name?: string; date?: string; location?: string; description?: string; notes?: string;
  authors?: PersonInput[]; recipients?: PersonInput[];
  dateUnconfirmed?: boolean; locationUnconfirmed?: boolean;
}

const TEXT_FIELDS = ['name', 'date', 'location', 'description', 'notes'] as const;
const PEOPLE_FIELDS = [['authors', 'senders'], ['recipients', 'recipients']] as const; // tool name, stored name

/** An empty document with the given pages, as the app creates it. */
export const newDocument = (id: string, pages: DocumentPage[], now = Date.now()): ArchiveDocument =>
  ({ id, name: '', pages, uploadDate: now, senders: [], recipients: [], date: '', location: '', description: '', notes: '' });

/** The fields to change. A value the document already has is only replaced or cleared with `replace`. */
export const planDocumentUpdate = (document: ArchiveDocument, tree: FamilyTreeData, input: DocumentInput, replace = false): { patch: FieldPatch; changed: string[] } => {
  const patch: FieldPatch = {};
  const changed: string[] = [], blocked: string[] = [];

  for (const field of TEXT_FIELDS) {
    if (input[field] === undefined) continue;
    const value = input[field]!.trim(), current = document[field] || '';
    if (field === 'date' && value && (!isPartialDate(value) || value.startsWith('--'))) throw new Error(`The date must be YYYY, YYYY-MM or YYYY-MM-DD (got "${input.date}").`);
    const limit = field === 'name' || field === 'location' ? MAX_DOCUMENT_NAME : MAX_DOCUMENT_TEXT;
    if (value.length > limit) throw new Error(`Keep the ${field} under ${limit} characters.`);
    if (field === 'name' && /[\r\n]/.test(value)) throw new Error('The name must be one line.');
    if (value === current.trim()) continue;
    if (current.trim() && !replace) { blocked.push(`${field} ("${current.slice(0, 80)}")`); continue; }
    patch[field] = value;
    changed.push(field);
  }

  const unconfirmed = { ...document.unconfirmed };
  for (const field of ['date', 'location'] as const) {
    const mark = input[`${field}Unconfirmed`];
    const value = (patch[field] ?? document[field]) as string;
    if (mark && !value) throw new Error(`There is no ${field} to mark as unconfirmed.`);
    const before = Boolean(document.unconfirmed?.[field]);
    // A mark belongs to the value it was set for.
    const after = mark ?? (field in patch ? false : before);
    if (after === before) continue;
    if (before && !(field in patch) && !replace) { blocked.push(`${field} mark (the family is not sure about it)`); continue; }
    unconfirmed[field] = after;
    patch.unconfirmed = unconfirmed;
    changed.push(`${field} mark`);
  }

  const resolver = personResolver(tree), index = indexPeople(tree.people);
  for (const [field, stored] of PEOPLE_FIELDS) {
    if (input[field] === undefined) continue;
    const keyOf = (entry: Correspondent) => resolveCorrespondent(entry, index).key;
    const existing = new Map(document[stored].map(entry => [keyOf(entry), entry]));
    const next = new Map<string, Correspondent>();
    let clearsMark = false;
    for (const { person, unconfirmed: unsure } of input[field]!) {
      const known = resolver.find(person);
      const name = known ? known.name : normalizePersonName(person);
      if (!name) throw new Error(`One of the ${field} has no name.`);
      const entry: Correspondent = { name, ...(known ? { personId: known.id } : {}) };
      const key = keyOf(entry), before = existing.get(key);
      if (before?.unconfirmed && unsure === false) clearsMark = true;
      const { unconfirmed: _, ...kept } = before ?? entry;
      next.set(key, { ...kept, ...(unsure ?? before?.unconfirmed ? { unconfirmed: true } : {}) });
    }
    const value = [...next.values()];
    const same = value.length === document[stored].length && value.every((entry, position) => {
      const current = document[stored][position];
      return keyOf(entry) === keyOf(current) && Boolean(entry.unconfirmed) === Boolean(current.unconfirmed);
    });
    if (same) continue;
    const removed = [...existing.keys()].filter(key => !next.has(key)).map(key => existing.get(key)!.name);
    if ((removed.length || clearsMark) && !replace) { blocked.push(`${field} (${removed.length ? `would remove ${removed.join(', ')}` : 'would clear an unconfirmed mark'})`); continue; }
    patch[stored] = value;
    changed.push(field);
  }

  if (blocked.length) throw new Error(`Nothing was saved: this would replace what the document already has: ${blocked.join('; ')}. If the user wants that, repeat with replace: true.`);
  if (!changed.length) throw new Error('Nothing to change: give at least one detail that differs from what the document has.');
  return { patch, changed };
};
