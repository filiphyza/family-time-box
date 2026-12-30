// What the change history says about a save. The server writes it (functions/src/history.ts), the app shows it.
import type { FamilyTreeData, FamilyTreePerson } from '../types';
import { isBase } from './movedDetails';

export type HistoryKind = 'photo' | 'document' | 'notes' | 'file' | 'person' | 'family' | 'treeSuggestion' | 'suggestion' | 'member' | 'settings';
/** What editors may read about; the rules refuse them the rest. */
export const EDITOR_HISTORY: readonly HistoryKind[] = ['photo', 'document', 'notes', 'file', 'person', 'family', 'treeSuggestion', 'suggestion'];
export const OWNER_HISTORY: readonly HistoryKind[] = [...EDITOR_HISTORY, 'member', 'settings'];
export interface HistoryChange { field: string; before?: unknown; after?: unknown }
export interface HistoryEntry {
  kind: HistoryKind;
  targetId: string;
  label: string; // a name to show once the object is gone
  targets: string[]; // 'photo:<id>', 'person:<id>'…: where the entry is shown
  action: 'start' | 'created' | 'changed' | 'deleted';
  at: number;
  by: string | null;
  byPersonId?: string; // from the member record when the entry is written
  via: 'app' | 'claude' | 'server' | 'script' | 'unknown';
  late?: true; // added by the nightly check
  changes: HistoryChange[];
  record: Record<string, unknown>; // as it was after this change; of something deleted, before it
}
export type NewHistoryEntry = Omit<HistoryEntry, 'at' | 'late'>;
/** One thing that has a history of its own. The family tree is one record, but each person and family in it is one of these. */
export interface HistoryObject { kind: HistoryKind; targetId: string; label: string; targets: string[]; record: Record<string, unknown> }

/** Computed, or about the save itself. */
export const HISTORY_IGNORED: readonly string[] = ['thumbnailUrl', 'thumbnailSource', 'serverAnalysis', 'autoSuggestions', 'isRestoring', 'taggedAt', 'faceRecognition', 'similarityIndex', 'duplicateCheck',
  'lastSeenAt', 'changedBy', 'changedVia', 'deletingBy'];
/** The entry about the starting person belongs to no family of the tree. */
export const WHOLE_TREE = 'tree';

type Data = Record<string, any>;
const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 200) : '';
const isGroup = (value: unknown): value is Data => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const without = (data: Data) => Object.fromEntries(Object.entries(data).filter(([field]) => !HISTORY_IGNORED.includes(field)));

const objectsOf = (path: string, data: Data | undefined): HistoryObject[] => {
  if (!data) return [];
  const [collection, id] = path.split('/'), record = without(data);
  const one = (kind: HistoryKind, label: string, targets: string[] = []): HistoryObject[] => [{ kind, targetId: id, label, targets: [`${kind}:${id}`, ...targets], record }];
  if (collection === 'photos') return one('photo', text(data.description) || text(data.fileName) || id);
  if (collection === 'documents') return one('document', text(data.name) || text(data.pages?.[0]?.fileName) || id);
  // What they are about is said like that of a suggestion.
  if (path.startsWith('photoNotes/') || path.startsWith('documentNotes/')) {
    const about = collection === 'photoNotes' ? 'photo' : 'document';
    return [{ kind: 'notes', targetId: `${about}:${id}`, label: text(data.notes) || id, targets: [`${about}:${id}`], record: { ...record, kind: about, targetId: id } }];
  }
  if (collection === 'photoFiles') {
    // What a join keeps for itself until it is done is nothing that anybody did.
    const kept = Object.entries(data.scans ?? {}).filter(([name]) => !isBase(name));
    return !kept.length && Object.keys(data.scans ?? {}).length ? [] : [{ kind: 'file', targetId: id, label: id, targets: [`photo:${id}`], record: { ...record, ...(data.scans ? { scans: Object.fromEntries(kept) } : {}), kind: 'photo', targetId: id } }];
  }
  if (collection === 'members') return one('member', id);
  if (collection === 'suggestions') return one('suggestion', text(data.value) || id, [`${data.kind}:${data.targetId}`]);
  if (path === 'archive/settings') return one('settings', id);
  if (path === 'archive/treeSuggestions') return (data.suggestions || []).map((item: Data) => ({ kind: 'treeSuggestion', targetId: item.id, label: text(item.name) || item.id, targets: [`treeSuggestion:${item.id}`, `person:${item.personId}`], record: item }));
  if (path !== 'archive/familyTree') return [];
  const { people = [], families = [] } = data as Partial<FamilyTreeData>, names = new Map(people.map((person: FamilyTreePerson) => [person.id, person.name]));
  return [
    ...people.map((person): HistoryObject => ({ kind: 'person', targetId: person.id, label: text(person.name) || person.id, targets: [`person:${person.id}`], record: { ...person } })),
    ...families.map((family): HistoryObject => {
      const members = [...family.parentIds, ...family.childIds];
      return { kind: 'family', targetId: family.id, label: text(members.map(member => names.get(member) ?? '?').join(', ')), targets: [`family:${family.id}`, ...members.map(member => `person:${member}`)], record: { ...family } };
    }),
  ];
};

/** The single details of a record, those inside others as "unconfirmed.date". Lists stay whole. */
export const details = (record: Data, prefix = ''): Map<string, unknown> => new Map(Object.entries(record).flatMap(([field, value]) =>
  isGroup(value) ? [...details(value, `${prefix}${field}.`)] : value === undefined ? [] : [[prefix + field, value] as const]));
/** Without the key in the link of an image: it is renewed for all images at once (functions/src/images.ts), and the image stays the same. */
const sameImage = (value: string) => value.startsWith('https://firebasestorage.googleapis.com/') ? value.replace(/([?&])token=[\w-]+/, '$1') : value;
/** The same text for the same value, whatever the order of its fields. */
const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => typeof item === 'string' ? sameImage(item) : isGroup(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item) ?? '';

/** An AI key is a secret: that there is one is all the history may know. */
const isSecret = (kind: HistoryKind, field: string) => kind === 'settings' && field.split('.').includes('keys');
const hideSecrets = (record: Data, inside = false): Data => Object.fromEntries(Object.entries(record).flatMap(([field, value]) =>
  isGroup(value) ? [[field, hideSecrets(value, inside || field === 'keys')]] : !inside ? [[field, value]] : value ? [[field, 'set']] : []));
const shown = (object: HistoryObject): HistoryObject => object.kind === 'settings' ? { ...object, record: hideSecrets(object.record) } : object;

/** What to compare a record with later on. */
export const historyFingerprint = ({ record }: Pick<HistoryObject, 'record'>): string => stable([...details(record)].sort(([a], [b]) => a < b ? -1 : 1));
/** Everything in a stored record that has a history, without secrets. */
export const historyObjects = (path: string, data: object | undefined): HistoryObject[] => objectsOf(path, data as Data | undefined).map(shown);

const changesBetween = (kind: HistoryKind, before: Data, after: Data): HistoryChange[] => {
  const old = details(before), now = details(after);
  return [...new Set([...old.keys(), ...now.keys()])].sort().flatMap(field => {
    const value = (from: Map<string, unknown>) => isSecret(kind, field) ? from.get(field) || undefined : from.get(field);
    const [was, is] = [value(old), value(now)];
    if (stable(was) === stable(is) || is === undefined && field === 'notes' && (kind === 'photo' || kind === 'document')) return []; // moved to a record of their own (utils/privateNotes.ts)
    const show = (item: unknown) => isSecret(kind, field) ? 'set' : item;
    return [{ field, ...(was === undefined ? {} : { before: show(was) }), ...(is === undefined ? {} : { after: show(is) }) }];
  });
};

type Actor = Pick<HistoryEntry, 'by' | 'via'>;
export const NOBODY: Actor = { by: null, via: 'unknown' };
/** Who made a save, as the record itself says. */
export const historyActor = (path: string, before: object | undefined, after: object | undefined): Actor => {
  const was = (before ?? {}) as Data, is = after as Data | undefined;
  if (path.startsWith('suggestions/')) return { by: is ? is.decidedBy ?? is.by ?? null : was.by ?? null, via: 'app' };
  const [by, via] = is ? [is.changedBy, is.changedVia] : was.deletingBy ? [was.deletingBy, was.changedVia] : [];
  return { by: typeof by === 'string' && by.includes('@') ? by : null, via: ['app', 'claude', 'server', 'script'].includes(via) ? via : 'unknown' };
};

/** The entry for one object, or null when nothing in it changed. Without `before` it is new, without `after` gone. */
export const historyEntry = (before: HistoryObject | undefined, after: HistoryObject | undefined, actor: Actor): NewHistoryEntry | null => {
  const object = (after ?? before)!, changes = before && after ? changesBetween(object.kind, before.record, after.record) : [];
  if (before && after && !changes.length || !before && object.kind === 'notes' && actor.via === 'script') return null; // scripts/move-notes.mjs adds no notes, it moves them
  return { ...shown(object), targets: [...new Set([...after?.targets ?? [], ...before?.targets ?? []])], action: !before ? 'created' : after ? 'changed' : 'deleted', ...actor, changes };
};

/** What one save of a stored record adds to the history: nothing when only ignored fields changed. */
export const historyEntries = (path: string, before: object | undefined, after: object | undefined): NewHistoryEntry[] => {
  const actor = historyActor(path, before, after), key = (object: HistoryObject) => `${object.kind}:${object.targetId}`;
  const [old, now] = [before, after].map(data => new Map(objectsOf(path, data as Data | undefined).map(object => [key(object), object])));
  const entries = [...new Set([...now.keys(), ...old.keys()])].flatMap(id => historyEntry(old.get(id), now.get(id), actor) ?? []);
  const [was, is] = [before, after].map(data => (data as Partial<FamilyTreeData> | undefined)?.rootId);
  if (path === 'archive/familyTree' && before && after && was !== is) entries.push({
    kind: 'family', targetId: WHOLE_TREE, label: text((after as FamilyTreeData).people.find(person => person.id === is)?.name), targets: [was, is].flatMap(id => id ? `person:${id}` : []),
    action: 'changed', ...actor, changes: [{ field: 'rootId', ...(was ? { before: was } : {}), ...(is ? { after: is } : {}) }], record: { rootId: is ?? null } });
  return entries;
};
