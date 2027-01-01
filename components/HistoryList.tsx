import React, { useEffect, useRef, useState } from 'react';
import type { Language } from '../types';
import { loadHistory, type HistoryFilter, type StoredHistoryEntry } from '../services/history';
import { listMembers } from '../services/memberAdmin';
import { details, EDITOR_HISTORY, OWNER_HISTORY, type HistoryChange, type HistoryKind } from '../utils/history';
import { fileDetailsTranslations, formatTaken } from '../utils/fileDetailsTranslations';
import { historyTranslations } from '../utils/historyTranslations';
import { shownScanId } from '../utils/fileSource';
import { formatPartialDate } from '../utils/partialDates';
import { personLabel } from '../utils/people';
import type { PeopleDirectory } from '../utils/personDirectory';
import type { SuggestionTargets } from '../hooks/useFamilySuggestions';
import type { SuggestionKind } from '../utils/familySuggestions';
import { familySuggestionTranslations } from '../utils/familySuggestionTranslations';
import { describeTarget } from './FamilySuggestionList';
import { translations } from '../utils/translations';
import { ModalDialog } from './ModalDialog';

interface Props { language: Language; targets: SuggestionTargets; owner: boolean; /** Only what is about this, as "photo:<id>". */ target?: string }
type Scans = Record<string, Record<string, unknown> | null>;
type Words = (typeof historyTranslations)['en'];

const DATES = new Set(['dateOfPhoto', 'date', 'birthDate', 'deathDate']);
const PERSON_IDS = new Set(['parentIds', 'childIds', 'rootId', 'personId', 'personIds', 'byPersonId']);
const FILES = new Set(['originalUrl', 'originalRevision', 'restoredUrl', 'avatarCrop', 'avatarPhotoId']);
/** Follow from another detail that is shown, or say nothing to a reader. */
const HIDDEN = new Set(['id', 'originalRevision', 'mergedIds', 'personIds', 'pages.id', 'series.id', 'status', 'decidedBy', 'decidedAt', 'createdAt', 'by', 'byPersonId', 'kind', 'targetId', 'addedAt']);
const FILE_HIDDEN = new Set(['commentSource', 'printSizeCalculated']);
const PROVIDERS: Record<string, string> = { gemini: 'Gemini', claude: 'Claude', fal: 'FLUX' };

const SCAN = /^scans\.([^.]+)(?:\.(.+))?$/;
/** Which scan each field of a file record belongs to, by its file name; nothing when they are all of one scan. */
const scanNamer = (fields: string[], fileName: (scan: string) => unknown) => {
  const several = new Set(fields.flatMap(field => SCAN.exec(field)?.[1] ?? [])).size > 1;
  return (field: string, label: string) => {
    const [, scan, detail] = SCAN.exec(field) ?? [], file = several && detail !== 'fileName' && scan && fileName(scan);
    return file ? `${label} (${file})` : label;
  };
};

const describer = (language: Language, { directory, photos }: SuggestionTargets) => {
  const h = historyTranslations[language], fileFields: Record<string, string> = fileDetailsTranslations[language].fields;
  const person = (id: unknown) => { const found = directory.index.byId.get(String(id)); return found ? personLabel(found) : undefined; };
  const show = (field: string, value: unknown): string => {
    if (value === undefined || value === null || value === '' || Array.isArray(value) && !value.length) return h.nothing;
    if (Array.isArray(value)) return value.map(item => typeof item === 'object' && item ? String(item.name || person(item.personId) || item.fileName || item.id || '…') : show(field, item)).join(', ');
    if (typeof value === 'boolean') return value ? h.yes : h.no;
    if (field === 'uploadDate' && typeof value === 'number') return new Date(value).toLocaleDateString(language === 'sk' ? 'sk-SK' : 'en-GB');
    if (field === 'taken') return formatTaken(String(value), language);
    if (DATES.has(field)) return formatPartialDate(String(value), language);
    if (PERSON_IDS.has(field)) return person(value) ?? String(value);
    if (field === 'notInSeries') return photos?.find(({ series }) => series?.id === value)?.series?.name ?? '…';
    if (field === 'separateFrom' || field === 'notWith' || field === 'rescanOf') { const photo = photos?.find(({ id }) => id === value) ?? photos?.find(({ mergedIds }) => mergedIds?.includes(String(value))); return photo ? photo.description || photo.fileName : '…'; } // one of them; a deleted photo has no name any more
    if (field === 'role') return h.roles[value as keyof Words['roles']] ?? String(value);
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  };
  /** "aiMetadata.location.value" is the AI's suggestion of a place; its reasons are not listed. Null: not shown. */
  const name = (stored: string): { field: string; label: string } | null => {
    const [ofScan, , detail] = SCAN.exec(stored) ?? [];
    if (ofScan) return !detail || FILE_HIDDEN.has(detail) ? null : { field: detail, label: fileFields[detail] ?? detail };
    const path = stored, parts = path.split('.'), last = parts.at(-1)!;
    if (HIDDEN.has(path) || HIDDEN.has(last) && parts.length > 1) return null;
    if (parts[0] === 'restoredFrame') return null; // comes with the restored image
    if (parts.includes('keys')) return { field: 'key', label: h.key.replace('{name}', PROVIDERS[last] ?? last) };
    if (parts[0] === 'aiMetadata') return last === 'value' ? { field: parts[1], label: `${h.aiSuggestion}: ${h.fields[parts[1]] ?? parts[1]}` } : null;
    if (parts[0] === 'unconfirmed') return { field: `unconfirmed.${last}`, label: `${h.unsure}: ${h.fields[last] ?? last}` };
    if (parts[0] === 'notFromSeries') return { field: last, label: parts.length > 1 ? `${h.fields.notFromSeries}: ${h.fields[last] ?? last}` : h.fields.notFromSeries };
    if (parts[0] === 'series') return last === 'name' ? { field: last, label: h.fields.series } : null;
    if (parts[0] === 'avatarCrop') return { field: 'avatarCrop', label: h.fields.avatarCrop };
    return { field: last, label: h.fields[last] ?? path };
  };
  /** By the photo as it is now, for a scan whose entry does not say it. */
  const scanFile = (photoId: unknown, scanId: string) => {
    const photo = photos?.find(({ id }) => id === photoId);
    return photo && (shownScanId(photo) === scanId ? photo : photo.otherScans?.find(({ id }) => id === scanId))?.fileName;
  };
  const line = ({ field: path, before, after }: HistoryChange) => {
    const found = name(path);
    if (!found) return null;
    return { label: found.label, text: found.field === 'key' || FILES.has(found.field) ? before === undefined || after === undefined ? `${before === undefined ? h.actions.created : h.actions.deleted}`.toLowerCase() : h.changed : `${show(found.field, before)} → ${show(found.field, after)}` };
  };
  return { h, person, show, name, line, scanFile };
};
type Describer = ReturnType<typeof describer>;

const LONG = 160;
const Line: React.FC<{ label: string; text: string; showAll: string }> = ({ label, text, showAll }) => <div className="break-words">
  <span className="text-ink-soft">{label}: </span>{text.length <= LONG ? text : <>{text.slice(0, LONG)}… <details className="inline"><summary className="cursor-pointer text-ink-soft underline">{showAll}</summary><p className="whitespace-pre-line pt-1">{text}</p></details></>}
</div>;

/** All details of what is gone, or of how something was at the start. */
const Record_: React.FC<{ kind: HistoryKind; record: Record<string, unknown>; words: Describer }> = ({ kind, record, words: { h, name, show, scanFile } }) => {
  // All that a file record says is inside its scans.
  const fields: (readonly [string, unknown])[] = kind !== 'file' ? Object.entries(record)
    : Object.entries((record.scans ?? {}) as Scans).flatMap(([id, scan]) => [...details(scan ?? {})].map(([field, value]) => [`scans.${id}.${field}`, value] as const));
  const withScan = scanNamer(fields.map(([field]) => field), scan => (record.scans as Scans)[scan]?.fileName ?? scanFile(record.targetId, scan));
  const lines = fields.flatMap(([field, value]) => {
    const found = name(field), empty = value === undefined || value === null || value === '' || typeof value === 'object' && !Object.keys(value as object).length;
    return !found || empty || FILES.has(field) || typeof value === 'object' && !Array.isArray(value) ? [] : [{ key: field, label: withScan(field, found.label), text: show(found.field, value) }];
  });
  return lines.length ? <details><summary className="cursor-pointer text-ink-soft underline">{h.details}</summary><div className="space-y-1 pt-1">{lines.map(({ key, ...line }) => <Line key={key} {...line} showAll={h.showAll} />)}</div></details> : null;
};

const Entry: React.FC<{ entry: StoredHistoryEntry; words: Describer; language: Language; targets: SuggestionTargets; named: boolean }> = ({ entry, words, language, targets, named }) => {
  const { h, person, line, scanFile } = words, { kind, action, by, byPersonId, via, at, changes, record, late } = entry;
  const who = person(byPersonId) ?? by ?? (via === 'server' ? h.automatic : via === 'script' ? h.script : h.unknown);
  const time = new Intl.DateTimeFormat(language === 'sk' ? 'sk-SK' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at);
  const suggestion = kind === 'suggestion';
  const suggestedBy = suggestion ? person(record.byPersonId) ?? String(record.by ?? h.unknown) : '';
  const about = () => {
    const of = record.kind as SuggestionKind, { known, exists, title } = describeTarget(of, String(record.targetId), targets, language);
    return `${h.kinds[of]}${exists ? `: ${title}` : known ? `: ${familySuggestionTranslations[language].gone}` : ''}`;
  };
  const title = !suggestion ? h.actions[action] : action === 'deleted' ? h.takenBack : (record.status === 'confirmed' || record.status === 'dismissed' ? h.decided[record.status] : h.suggested).replace('{by}', suggestedBy).replace('{who}', who);
  // A scan that is gone has its name only among the changes.
  const withScan = scanNamer(changes.map(({ field }) => field), scan => { const named = changes.find(({ field }) => field === `scans.${scan}.fileName`); return (record.scans as Scans)?.[scan]?.fileName ?? named?.after ?? named?.before ?? scanFile(record.targetId, scan); });
  const shownLine = (change: HistoryChange) => { const found = line(change); return found && { ...found, label: withScan(change.field, found.label) }; };
  const lines = suggestion ? [{ label: h.fields[String(record.field)] ?? String(record.field), text: words.show(({ date: 'date', birthDate: 'birthDate', deathDate: 'deathDate' } as Record<string, string>)[String(record.field)] ?? 'value', record.value) + (record.unsure === true ? ' (?)' : '') }]
    : changes.flatMap((change, index) => { const shown = shownLine(change);
      // Lines with one name are one thing, as the two of a portrait; under "scans." they may be two scans.
      const told = () => changes.slice(0, index).some(other => { const same = shownLine(other); return same?.label === shown!.label && (!change.field.startsWith('scans.') || same.text === shown!.text); });
      return shown && !told() ? [shown] : []; });
  return <li className="space-y-1 py-3 text-sm text-ink">
    <p className="text-xs text-ink-soft"><time dateTime={new Date(at).toISOString()}>{time}</time>{!suggestion && <> · <span className="font-semibold text-ink">{who}</span></>}{via === 'claude' && ` · ${h.withClaude}`}{late && ` · ${h.late}`}</p>
    {named && <p className="break-words font-semibold">{h.kinds[kind]} · {suggestion || kind === 'notes' || kind === 'file' ? about() : kind === 'person' && person(entry.targetId) || (kind === 'settings' ? '' : entry.label) || '…'}</p>}
    {(suggestion || action !== 'changed') && <p>{title}</p>}
    {lines.map(item => <Line key={item.label + item.text} {...item} showAll={h.showAll} />)}
    {!suggestion && (action === 'deleted' || action === 'start' || action === 'created') && <Record_ kind={kind} record={record} words={words} />}
  </li>;
};

/** Changes, newest first. Without a `target` everything, with a choice of who and what. */
export const HistoryList: React.FC<Props> = ({ language, targets, owner, target }) => {
  const words = describer(language, targets), { h, person } = words, t = translations[language];
  const [entries, setEntries] = useState<StoredHistoryEntry[]>([]);
  const [state, setState] = useState<'loading' | 'failed' | 'more' | 'done'>('loading');
  const [filter, setFilter] = useState<HistoryFilter>({ target });
  const [people, setPeople] = useState<Map<string, string>>(new Map());
  const version = useRef(0);
  const meet = (list: { by: string | null; byPersonId?: string }[]) => setPeople(known => new Map([...known, ...list.flatMap(({ by, byPersonId }) => by ? [[by, person(byPersonId) ?? by] as const] : [])]));
  const load = async (after?: StoredHistoryEntry) => {
    const current = ++version.current;
    setState('loading');
    try {
      const loaded = await loadHistory(owner, filter, after);
      if (current !== version.current) return;
      setEntries(known => after ? [...known, ...loaded.entries] : loaded.entries);
      meet(loaded.entries);
      setState(loaded.more ? 'more' : 'done');
    } catch (error) { console.error('Could not load the history', error); if (current === version.current) setState('failed'); }
  };
  useEffect(() => { setEntries([]); void load(); return () => { version.current++; }; }, [filter]);
  // The owner can choose among everyone; an editor among those who are in what was loaded.
  useEffect(() => { if (owner && !target) listMembers().then(members => meet(members.map(({ email, personId }) => ({ by: email, byPersonId: personId }))), () => {}); }, []);
  const button = 'min-h-[40px] rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink hover:border-ink-soft sm:min-h-[36px]';
  const select = 'min-h-[40px] w-full rounded border border-edge bg-paper px-2 text-base text-ink sm:min-h-[36px] sm:text-sm';
  return <div className="space-y-4">
    {!target && <div className="grid gap-3 sm:grid-cols-2">
      <label className="space-y-1 text-sm text-ink"><span>{h.who}</span><select aria-label={h.who} value={filter.by ?? ''} onChange={event => setFilter({ ...filter, by: event.target.value || undefined })} className={select}>
        <option value="">{h.everyone}</option>{[...people].sort(([, a], [, b]) => a.localeCompare(b, language)).map(([email, name]) => <option key={email} value={email}>{name}</option>)}</select></label>
      <label className="space-y-1 text-sm text-ink"><span>{h.what}</span><select aria-label={h.what} value={filter.kind ?? ''} onChange={event => setFilter({ ...filter, kind: (event.target.value || undefined) as HistoryKind | undefined })} className={select}>
        <option value="">{h.everything}</option>{(owner ? OWNER_HISTORY : EDITOR_HISTORY).map(kind => <option key={kind} value={kind}>{h.kindFilter[kind]}</option>)}</select></label>
    </div>}
    {entries.length > 0 && <ul aria-label={h.list} className="divide-y divide-hairline border-y border-hairline">{entries.map(entry => <Entry key={entry.id} entry={entry} words={words} language={language} targets={targets} named={!target} />)}</ul>}
    {state === 'loading' && <p role="status" className="text-sm text-ink-soft">{h.loading}</p>}
    {state === 'failed' && <div role="alert" className="space-y-3 border-l-[3px] border-oxblood bg-vellum p-4 text-sm text-ink"><p>{h.loadFailed}</p><button type="button" onClick={() => void load(entries.at(-1))} className={button}>{t.treeRetry}</button></div>}
    {state === 'done' && !entries.length && <p role="status" className="text-sm text-ink">{h.empty}</p>}
    {state === 'more' && <button type="button" onClick={() => void load(entries.at(-1))} className={button}>{h.older}</button>}
  </div>;
};

export const HistoryDialog: React.FC<Props & { onClose: () => void }> = ({ onClose, ...list }) =>
  <ModalDialog title={translations[list.language].history} language={list.language} onClose={onClose}><HistoryList {...list} /></ModalDialog>;
