import type { ArchiveDocument, Correspondent, DocumentPage } from '../types';

/**
 * What an edit did to a document, instead of what the document looked like afterwards: applied to the record as it is
 * stored by then, it leaves alone what another device changed.
 */
export interface DocumentEdit {
  /** New values, `unconfirmed.date` for one mark; undefined removes the field. */
  fields: Record<string, unknown>;
  lists: ListEdit[];
}

const personKey = ({ personId, name }: Correspondent) => personId ? `id ${personId}` : `name ${name}`;
const KEYS = { pages: (page: DocumentPage) => page.id, senders: personKey, recipients: personKey };
export const DOCUMENT_LISTS = Object.keys(KEYS) as (keyof typeof KEYS)[];
type Item = Record<string, unknown>;

export interface ListEdit {
  list: keyof typeof KEYS;
  added: Item[];
  removed: string[];
  changed: [key: string, fields: Item][]; // null removes a field
  /** All keys in their new order; only when something was moved. */
  order?: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const changedKeys = (before: object, after: object) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => !same((before as Item)[key], (after as Item)[key]));

/** The fields that differ, as new values. The two marks in `unconfirmed` count as fields of their own. */
export const changedFields = (before: ArchiveDocument, after: ArchiveDocument): Record<string, unknown> => {
  const flat = ({ unconfirmed, ...rest }: ArchiveDocument): Item =>
    ({ ...rest, ...Object.fromEntries(Object.entries(unconfirmed || {}).map(([key, value]) => [`unconfirmed.${key}`, value])) });
  const next = flat(after);
  return Object.fromEntries(changedKeys(flat(before), next).map(key => [key, next[key]]));
};

const listEdit = (list: ListEdit['list'], before: Item[], after: Item[]): ListEdit | null => {
  const keyOf = KEYS[list] as unknown as (item: Item) => string;
  const old = new Map(before.map(item => [keyOf(item), item])), now = new Map(after.map(item => [keyOf(item), item]));
  const added = after.filter(item => !old.has(keyOf(item)));
  const removed = [...old.keys()].filter(key => !now.has(key));
  const changed = [...now].flatMap(([key, item]): ListEdit['changed'] => {
    const fields = old.has(key) ? changedKeys(old.get(key)!, item) : [];
    return fields.length ? [[key, Object.fromEntries(fields.map(field => [field, item[field] ?? null]))]] : [];
  });
  const order = [...now.keys()];
  const moved = !same(order, [...[...old.keys()].filter(key => now.has(key)), ...added.map(keyOf)]);
  return added.length || removed.length || changed.length || moved ? { list, added, removed, changed, ...(moved ? { order } : {}) } : null;
};

const applyListEdit = (stored: Item[], { list, added, removed, changed, order }: ListEdit): Item[] => {
  const keyOf = KEYS[list] as unknown as (item: Item) => string;
  const fields = new Map(changed);
  const next = stored.filter(item => !removed.includes(keyOf(item))).map(item => fields.has(keyOf(item))
    ? Object.fromEntries(Object.entries({ ...item, ...fields.get(keyOf(item)) }).filter(([, value]) => value !== null)) : item);
  next.push(...added.filter(item => !next.some(other => keyOf(other) === keyOf(item))));
  // A document needs a page: the last one stays when each of two devices removed the other's.
  if (list === 'pages' && !next.length) return stored;
  // What was added elsewhere is not in `order` and stays at the end.
  return order ? [...order.flatMap(key => next.filter(item => keyOf(item) === key)), ...next.filter(item => !order.includes(keyOf(item)))] : next;
};

/**
 * Whether an edit that may have arrived can be made again, now that `stored` does not have it. `seen` is the record it
 * was made in. An added page never: it may have been removed since, and its scans with it.
 */
export const canRepeat = ({ lists }: DocumentEdit, seen: ArchiveDocument, stored: ArchiveDocument): boolean =>
  lists.every(({ list, added, changed }) => (list !== 'pages' || !added.length && !changed.length) && same(seen[list] || [], stored[list] || []));

/** What of an edit's lists the archive does not have, in words the user knows: names of pages. */
export interface LostChange { added: string[]; removed: string[]; order: boolean; senders: boolean; recipients: boolean }
export const lostChange = (stored: ArchiveDocument, edit: DocumentEdit): LostChange | null => {
  const lists = documentEdit(stored, applyDocumentEdit(stored, { ...edit, fields: {} }))?.lists;
  if (!lists) return null;
  const pages = lists.find(({ list }) => list === 'pages');
  return {
    added: (pages?.added || []).map(page => (page as unknown as DocumentPage).fileName),
    removed: stored.pages.filter(page => pages?.removed.includes(page.id)).map(page => page.fileName),
    order: Boolean(pages?.order || pages?.changed.length),
    senders: lists.some(({ list }) => list === 'senders'), recipients: lists.some(({ list }) => list === 'recipients'),
  };
};

/** `document` with the pages and people of `other`. */
export const withListsOf = (document: ArchiveDocument, other: ArchiveDocument): ArchiveDocument =>
  ({ ...document, pages: other.pages, senders: other.senders, recipients: other.recipients });

/** What turned `before` into `after`; null when nothing did. */
export const documentEdit = (before: ArchiveDocument, after: ArchiveDocument): DocumentEdit | null => {
  const fields = changedFields(before, after);
  const lists = DOCUMENT_LISTS.flatMap(list => {
    delete fields[list];
    return listEdit(list, (before[list] || []) as unknown as Item[], (after[list] || []) as unknown as Item[]) || [];
  });
  return lists.length || Object.keys(fields).length ? { fields, lists } : null;
};

export const applyDocumentEdit = (stored: ArchiveDocument, { fields, lists }: DocumentEdit): ArchiveDocument => {
  const next = { ...stored } as unknown as Item;
  for (const [path, value] of Object.entries(fields)) {
    const [field, mark] = path.split('.');
    const target = mark ? next[field] = { ...next[field] as object } as Item : next;
    if (value === undefined) delete target[mark || field];
    else target[mark || field] = value;
  }
  for (const edit of lists) next[edit.list] = applyListEdit((next[edit.list] || []) as Item[], edit);
  return next as unknown as ArchiveDocument;
};
