import type { FileDetails } from '../types';
import { EDITABLE, keywordParts } from './fileDetails';
import { parseCommentDate } from './photoCommentDates';

// Takes file data out of the internal notes, once: for scripts/move-file-details.mjs, never for the app.
// A line goes only when the details hold all of what it says. Whatever is not recognised stays as it is.

export interface RemovedLine { line: string; why: 'in details' | 'says nothing' }
/** `kept`: what stays of the blocks that were looked at, without their usual headings. */
export interface MovePlan { notes: string; details: FileDetails; removed: RemovedLine[]; kept: string[] }

const BACK = ['Text na rube', 'Rub', 'Zadná strana'];
const PLACE = 'Súbor na disku', MOVED = 'Nové umiestnenie súboru', COMMENT = 'Komentár zo súboru';
const ALL_LABELS = [PLACE, COMMENT, 'Názov', 'Dátum', 'Miesto', 'Formát', 'Osoby / mená', 'Osoby', ...BACK, 'Kľúčové slová'];
const DATE = String.raw`\d{1,2}\. ?\d{1,2}\. ?\d{4}`;
/** Decisions of the owner. `familyTitles`: a title that is a paragraph of the notes is the family's, so there is no mark. */
export interface MoveOptions { familyTitles?: boolean }
/** `heading` is only what Claude writes there; with anything else in it, it is a text like others. */
const KINDS = [
  { start: 'Metadáta zo súboru (doplnil Claude', heading: new RegExp(String.raw`^Metadáta zo súboru \(doplnil Claude,? ${DATE}\):`), labels: ALL_LABELS },
  { start: 'Kontext z archívu (doplnil Claude', heading: new RegExp(String.raw`^Kontext z archívu \(doplnil Claude,? ${DATE}\):`), labels: [PLACE, 'Formát', 'Kľúčové slová', COMMENT, 'Text na rube'] },
  { start: MOVED, heading: new RegExp(String.raw`^${MOVED} \((?:doplnil )?Claude,? ${DATE}(?:, podľa (?:dátumu|údajov) v aplikácii)?\):`), labels: [] },
];
const NOTHING = ['neuvedené', 'nemenované', 'rub nebol skenovaný', 'rub nebol naskenovaný', 'nenaskenovaná'];

/** One line of a block with what stands before it; also the lines below it that begin nothing new, as they are about it. */
interface Item { before: string; text: string; label?: string; value: string; goes?: RemovedLine['why'] }
interface Block { kind?: typeof KINDS[number]; usual?: boolean; heading: string; items: Item[] }

const itemOf = (before: string, text: string, labels: string[]): Item => {
  const start = /^[–-] /.exec(text)?.[0].length ?? 0, label = labels.find(name => text.startsWith(`${name}:`, start));
  return { before, text, label, value: label ? text.slice(start + label.length + 1).trim() : text };
};
const splitLine = (line: string, labels: string[]): Item[] => {
  const items: Item[] = [], next = new RegExp(` – (?=(?:${labels.join('|')}):)`, 'g');
  let from = 0, before = '';
  for (const { 0: { length }, index } of line.matchAll(next)) {
    const quotes = line.slice(from, index);
    if (quotes.split('„').length > quotes.split(/["“”]/).length) continue; // inside a quotation
    if (index > from) items.push(itemOf(before, line.slice(from, index), labels));
    [from, before] = [index + length, ' – '];
  }
  return [...items, itemOf(before, line.slice(from), labels)];
};
const parseBlock = (text: string): Block => {
  const kind = KINDS.find(({ start }) => text.startsWith(start));
  if (!kind) return { heading: text, items: [] };
  const [first, ...lines] = text.split('\n'), heading = kind.heading.exec(first)?.[0], rest = first.slice(heading?.length ?? 0), items: Item[] = [];
  const usual = heading !== undefined && (kind.start === MOVED || !rest.trim() || kind.labels.some(name => rest.startsWith(` – ${name}:`)));
  if (kind.start === MOVED && usual) items.push({ before: '', text: first, label: MOVED, value: rest.trim() });
  else if (usual && rest.trim()) items.push(...splitLine(rest, kind.labels));
  for (const line of lines) {
    const item = itemOf('\n', line, kind.labels), above = items.at(-1);
    if (item.label || /^[–-] /.test(line) || !above) items.push(item);
    else items[items.length - 1] = { ...above, text: `${above.text}\n${line}`, value: `${above.value}\n${line}`.trim() };
  }
  return { kind, usual, heading: !usual ? first : kind.start === MOVED ? '' : rest.trim() ? heading : first, items };
};
/** Blocks and what stands between them, in turns. */
const parts = (notes: string) => notes.split(/(\n(?:[^\S\n]*\n)+)/);
const blocksOf = (notes: string) => parts(notes).filter((_, index) => index % 2 === 0).map(parseBlock).filter(({ kind }) => kind);

const PICTURE = String.raw`\.(?:tiff?|jpe?g|png|webp)`, PLACE_AND_REST = new RegExp(`^(.+?${PICTURE})(?=[.,;]?$| [–(])(.*)$`, 'is');
/** A remark may follow; one that names another file makes it uncertain which is meant. */
const placeIn = (value: string) => {
  const [, place, rest] = PLACE_AND_REST.exec(value.trim()) ?? [];
  return place && !new RegExp(PICTURE, 'i').test(rest) ? place : undefined;
};
/** All places on disk that the notes name, the newest last; undefined for one that cannot be read. */
const placesIn = (notes: string): (string | undefined)[] => {
  const blocks = blocksOf(notes);
  return [
    ...blocks.flatMap(({ items }) => items.filter(({ label }) => label === PLACE).map(({ value }) => placeIn(value))),
    ...blocks.filter(({ kind }) => kind!.start === MOVED).map(({ heading, items }) => { const text = heading || items[0].text; return placeIn(text.slice(text.indexOf(':') + 1)); }),
  ];
};
export const placesNamed = (notes: string): string[] => placesIn(notes).filter(place => place !== undefined);
export const diskPath = (notes: string): string | undefined => placesIn(notes).at(-1);

const plain = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();
const same = (one: string | undefined, other: string | undefined) => one !== undefined && other !== undefined && plain(one) === plain(other);
const unquoted = (text: string) => /^„(.*)["“”]\.?$/s.exec(text)?.[1];
/** Where the notes say that Claude wrote a comment: a whole value, and with what stands around it. */
const CLAUDES = /^žiadny \(krátky popis doplnil Claude: („.*["“”])\)$/s, CLAUDES_ANYWHERE = /krátky popis doplnil Claude: „[^]*?["“”](?=\)|[^\S\n]*(?:\n|$))/g;
const claudesText = (value: string) => unquoted(CLAUDES.exec(value)?.[1] ?? '');
const isNothing = (value: string, ...more: string[]) => [...NOTHING, ...more].includes(plain(value).toLowerCase().replace(/\.$/, ''));
const saysNothing = ({ label = '', value }: Item) => isNothing(value, ...BACK.includes(label) ? ['žiadny'] : []);

/** What is written on the back. A remark about the scan is none, and in a block on one line another remark may follow. */
const backText = (item: Item) => {
  const { before, value } = item, quoted = unquoted(value);
  return quoted !== undefined && !/[„“”]/.test(quoted) ? quoted.trim() : !value || saysNothing(item) || /skenovan/i.test(value) || before === ' – ' && value.includes(' – ') ? undefined : value;
};
const sameDate = (value: string, { comment, commentSource, keywords }: FileDetails) => {
  const said = parseCommentDate(value), held = comment && !commentSource ? parseCommentDate(comment) : undefined;
  return Boolean(said && held) && said!.rest === '' && said!.date === held!.date && said!.unsure === (held!.unsure || keywordParts(keywords).estimated);
};
const inDetails = (item: Item, details: FileDetails): boolean => {
  const { label, value } = item;
  const { path, title, comment, printSize, back, keywords = [] } = details;
  const hasKeyword = (word: string) => keywords.some(keyword => same(keyword, word)), each = (separator: RegExp, test: (word: string) => boolean) => value.split(separator).every(word => word.trim() && test(word));
  switch (label) {
    case PLACE: case MOVED: return same(value, path);
    case COMMENT: return same(details.byClaude ? claudesText(value) : unquoted(value) ?? value, comment); // a mark must not contradict the line
    case 'Názov': return same(value, title);
    case 'Dátum': return sameDate(value, details);
    case 'Miesto': return hasKeyword(`Miesto: ${value}`);
    case 'Formát': return hasKeyword(`Formát: ${value}`) || /^[\d.,]+ ?[x×] ?[\d.,]+ cm$/.test(value) && same(keywordParts([`Formát: ${value}`]).printSize, printSize);
    case 'Osoby': case 'Osoby / mená': return each(/[,;]/, name => hasKeyword(`Osoba: ${name.trim()}`));
    case 'Kľúčové slová': return each(/;/, hasKeyword);
  }
  const text = label && BACK.includes(label) ? backText(item) : undefined;
  return text !== undefined && `\n${back ?? ''}\n`.includes(`\n${text}\n`);
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether the notes have this text somewhere. A short one has to be a whole line, value or quotation, as a year or a name stands in many sentences. */
const isIn = (notes: string, text: string) => {
  const words = plain(text);
  if (words.length >= 15 && words.split(' ').length >= 3) return new RegExp(`(?<![\\p{L}\\p{N}])${escaped(words)}(?![\\p{L}\\p{N}])`, 'u').test(plain(notes));
  const values = parts(notes).flatMap(block => [block, ...parseBlock(block).items.map(({ value }) => value), ...block.split('\n').flatMap(line => [line, line.replace(/^\s*[–-] /, ''), line.replace(/^[^:„]*:/, '')])]);
  return [...values, ...[...notes.matchAll(/„([^„“”"]*)["“”]/g)].map(([, quoted]) => quoted)].some(value => plain(value) === words);
};
/** What the scan said before, in Claude's block but not Claude's words. No label of its own: such a line always stays. */
const ORIGINAL = /Text na rube \/ pôvodný komentár:([^]*)/;
/** What the notes say about who wrote the file's title and comment. */
const authorsIn = (notes: string, { title, comment }: FileDetails) => {
  const blocks = blocksOf(notes), comments = blocks.flatMap(({ items }) => items.filter(({ label }) => label === COMMENT));
  const confirmed = comments.some(({ value }) => same(claudesText(value), comment));
  // Claude's own title and description in such a block may repeat what Claude wrote.
  const others = (confirmed ? [...parts(notes).filter(block => !parseBlock(block).kind), ...comments.map(({ value }) => value), ...blocks.flatMap(({ heading, items }) => [heading, ...items.map(({ text }) => text)]).flatMap(text => ORIGINAL.exec(text)?.[1].trim() ?? [])].join('\n\n') : notes).replace(CLAUDES_ANYWHERE, '');
  return {
    confirmed, quoted: Boolean(comment && plain(comment)) && isIn(others, comment!),
    familyTitle: Boolean(title && plain(title)) && parts(notes).some(block => !/claude/i.test(block) && same(block, title)),
  };
};
export type Mark = 'confirmed' | 'tag only' | 'quoted' | 'title';
/** Why the details of a plan are marked as Claude's ('confirmed', 'tag only') or not, although the file has the agent's tag ('quoted', 'title'). */
export const markOf = (notes: string, fromFile: FileDetails, details: FileDetails): { mark?: Mark; familyTitle: boolean } => {
  const { confirmed, quoted, familyTitle } = authorsIn(notes, details);
  return { mark: details.byClaude ? confirmed ? 'confirmed' : 'tag only' : fromFile.byClaude ? quoted ? 'quoted' : familyTitle ? 'title' : undefined : undefined, familyTitle };
};

/** `stored`: what the archive holds already; it is never replaced, and a mark is not put on a value it is not about. */
const detailsFrom = (notes: string, blocks: Block[], fromFile: FileDetails, stored: FileDetails, { familyTitles }: MoveOptions): FileDetails => {
  const details: FileDetails = { ...fromFile, ...stored }, place = diskPath(notes);
  for (const [mark, about] of [['printSizeCalculated', ['printSize']], ['commentSource', ['comment']], ['byClaude', ['title', 'comment']]] as const)
    if (stored[mark] === undefined && about.some(field => stored[field] !== undefined)) delete details[mark];
  if (place) details.path ??= place;
  const backs = [...new Set(blocks.flatMap(({ items }) => items).filter(({ label }) => label && BACK.includes(label)).map(backText).filter(text => text !== undefined))];
  if (backs.length) details.back ??= backs.join('\n');
  // The file's tag only says that the agent wrote into it, so the family's own words may be marked, too.
  const { confirmed, quoted, familyTitle } = authorsIn(notes, details);
  if (confirmed) details.byClaude = true;
  if (!stored.byClaude && (quoted || familyTitles && familyTitle)) delete details.byClaude;
  return Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined)) as FileDetails;
};

export const planMove = (notes: string, fromFile: FileDetails, stored: FileDetails = {}, options: MoveOptions = {}): MovePlan => {
  const all = parts(notes), blocks = all.map((text, index) => index % 2 ? undefined : parseBlock(text)), known = blocks.filter(block => block?.kind) as Block[];
  const details = detailsFrom(notes, known, fromFile, stored, options), removed: RemovedLine[] = [], kept: string[] = [];
  // One of the two lines alone would settle what nobody knows.
  const { confirmed, quoted } = authorsIn(notes, details), contradiction = confirmed && quoted;
  // An older place alone would be taken for the present one.
  const onePlace = placesIn(notes).every(place => same(place, details.path));
  for (const { items } of known) {
    for (const item of items) if (item.label && (onePlace || item.label !== PLACE && item.label !== MOVED)) {
      const nothing = saysNothing(item) || item.label === COMMENT && plain(item.value) === 'žiadny' && (!details.comment || details.byClaude);
      item.goes = !(contradiction && item.label === COMMENT) && inDetails(item, details) ? 'in details' : nothing ? 'says nothing' : undefined;
    }
    // Such a line is the heading, too.
    if (items[0]?.label === MOVED && items.some(({ goes }) => !goes)) items[0].goes = undefined;
  }
  let result = '', gap = '';
  blocks.forEach((block, index) => {
    if (!block) return;
    const stay = block.items.filter(({ goes }) => !goes), gone = block.items.filter(({ goes }) => goes);
    removed.push(...gone.map(({ text, goes }): RemovedLine => ({ line: text, why: goes! })));
    if (block.kind) kept.push(...block.usual ? [] : [block.heading], ...stay.map(({ text }) => text));
    if (gone.length && !stay.length && block.usual) {
      if (block.heading) removed.push({ line: block.heading, why: 'says nothing' });
      return;
    }
    result += gap + block.heading + stay.map(({ before, text }) => before + text).join('');
    gap = all[index + 1] ?? '';
  });
  return { notes: result, details, removed, kept };
};

/** Lines that are neither in the new notes nor among the removed ones, and new ones that nobody wrote. Knows nothing of the rules above. */
export const unaccounted = (before: string, { notes, removed }: Pick<MovePlan, 'notes' | 'removed'>): string[] => {
  const linesOf = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean);
  const present = linesOf(notes), gone = removed.flatMap(({ line }) => linesOf(line)), lost: string[] = [];
  const take = (list: string[], line: string, form = (text: string) => text) => { const index = list.findIndex(item => form(item) === line); if (index >= 0) list.splice(index, 1); return index >= 0; };
  for (const line of linesOf(before)) {
    if (take(present, line) || take(gone, line)) continue;
    let rest = plain(line); // several on one line, maybe with odd spaces between them
    for (const piece of gone.map(plain).sort((a, b) => b.length - a.length)) {
      const text = ` – ${piece}`, at = [...rest.matchAll(/ – /g)].map(({ index }) => index).find(index => rest.startsWith(text, index) && /^(?: – |$)/.test(rest.slice(index + text.length)));
      if (at !== undefined) { rest = rest.slice(0, at) + rest.slice(at + text.length); take(gone, piece, plain); }
    }
    if (!take(present, rest, plain) && !take(gone, rest, plain)) lost.push(line);
  }
  return [...lost, ...present, ...gone];
};

/** Whether somebody typed or emptied a field that people can change. The rest of an entry is the file's own. */
export const editedByHand = (entry: FileDetails, fromFile: FileDetails): boolean => {
  const own = keywordParts(entry.keywords);
  return EDITABLE.some(field => {
    const value = entry[field];
    if (value === undefined) return entry.fileName !== undefined && fromFile[field] !== undefined;
    return !(field === 'originalScan' && value === own.originalScan || field === 'printSize' && (value === own.printSize || entry.printSizeCalculated && !own.printSize));
  });
};
