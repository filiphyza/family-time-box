import { userCommentText, utf16Text, utf8Text } from './exif';

// Windows Comments is XPComment (UTF-16LE), independent of scanner timestamps.
// Keep only precision actually written in a note and decline conflicting dates.
const monthGroups = [
  'jan january januar januara januari leden ledna lednu',
  'feb february februar februara februari unor unora unoru',
  'mar march marec marca marci brezen brezna breznu',
  'apr april aprila aprili duben dubna dubnu',
  'may maj maja maji kveten kvetna kvetnu',
  'jun june juna juni cerven cervna cervnu',
  'jul july jula juli cervenec cervence cervenci',
  'aug august augusta auguste srpen srpna srpnu',
  'sep sept september septembra septembri zari',
  'oct october oktober oktobra oktobri rijen rijna rijnu',
  'nov november novembra novembri listopad listopadu',
  'dec december decembra decembri prosinec prosince prosinci',
];
const months = new Map(monthGroups.flatMap((names, index) => names.split(' ').map(name => [name, index + 1] as const)));
const monthPattern = [...months.keys()].sort((a, b) => b.length - a.length).join('|');
const normalized = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const pad = (value: number) => String(value).padStart(2, '0');
const validDate = (year: number, month?: number, day?: number) => {
  if (year < 1 || year > 9999 || month !== undefined && (month < 1 || month > 12)) return false;
  if (day === undefined) return true;
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month !== undefined && day >= 1 && day <= days[month - 1];
};

interface Place { start: number; end: number }
/** The date of a normalized text and where it is written, in order. */
const findDate = (text: string): { date: string; places: Place[] } | undefined => {
  if (!text.trim() || text.length > 65536) return undefined;
  // An abbreviated range must not become a single year. Hyphenated ISO months
  // are handled below; en/em dashes denote ranges in handwritten captions.
  if (/\b\d{4}(?:\s*[–—]\s*|\s+[-/]\s*|\s*[-/]\s+)\d{1,4}\b/.test(text)) return undefined;
  // A short local date range (1–2.7.1968 or 6.–7.1984) must not
  // be reduced to the final day or month just because its year is shared.
  if (/\b[0-9]{1,2}\.?\s*(?:[-–—/]|and|to|az|a)\s*[0-9]{1,2}\s*[./]\s*(?:[0-9]{1,2}\s*[./]\s*)?[0-9]{4}\b/.test(text)) return undefined;
  const mentionedMonths = [...text.matchAll(new RegExp(`(?<![\\p{L}])(${monthPattern})(?![\\p{L}])`, 'gu'))].map(match => months.get(match[1]));
  if (new Set(mentionedMonths).size > 1) return undefined;
  const dayRange = new RegExp(`\\b[0-9]{1,2}(?:st|nd|rd|th)?\\.?\\s*(?:[-–—/]|and|to|az|a)\\s*[0-9]{1,2}(?:st|nd|rd|th)?\\.?\\s+(?:${monthPattern})(?![\\p{L}])`, 'gu');
  if (dayRange.test(text)) return undefined;
  const found: Array<{ start: number; end: number; value: string }> = [];
  let invalid = false;
  const add = (match: RegExpMatchArray, year: number, month?: number, day?: number) => {
    const start = match.index!, end = start + match[0].length;
    if (found.some(item => start >= item.start && end <= item.end)) return;
    if (!validDate(year, month, day)) { invalid = true; return; }
    found.push({ start, end, value: String(year).padStart(4, '0') + (month === undefined ? '' : `-${pad(month)}`) + (day === undefined ? '' : `-${pad(day)}`) });
  };
  // ISO forms are unambiguous across languages.
  for (const match of text.matchAll(/(?<![\p{L}\d])([0-9]{4})-([0-9]{1,2})(?:-([0-9]{1,2}))?(?![\p{L}\d-])/gu)) {
    add(match, Number(match[1]), Number(match[2]), match[3] === undefined ? undefined : Number(match[3]));
  }
  // Local day.month.year notes; do not salvage a year from an impossible day.
  for (const match of text.matchAll(/(?<![\p{L}\d])([0-9]{1,2})\s*\.\s*([0-9]{1,2})\s*\.\s*([0-9]{4})(?![\p{L}\d])/gu)) add(match, Number(match[3]), Number(match[2]), Number(match[1]));
  for (const match of text.matchAll(/(?<![\p{L}\d./])([0-9]{1,2})\s*[/\.]\s*([0-9]{4})(?![\p{L}\d])/gu)) add(match, Number(match[2]), Number(match[1]));
  const namedDay = new RegExp(`(?<![\\p{L}\\d])([0-9]{1,2})(?:st|nd|rd|th)?\\.?\\s+(${monthPattern})\\.?\\s+([0-9]{4})(?![\\p{L}\\d])`, 'gu');
  for (const match of text.matchAll(namedDay)) add(match, Number(match[3]), months.get(match[2]), Number(match[1]));
  const englishDay = new RegExp(`(?<![\\p{L}\\d])(${monthPattern})\\.?\\s+([0-9]{1,2})(?:st|nd|rd|th)?[,]?\\s+([0-9]{4})(?![\\p{L}\\d])`, 'gu');
  for (const match of text.matchAll(englishDay)) add(match, Number(match[3]), months.get(match[1]), Number(match[2]));
  const namedMonth = new RegExp(`(?<![\\p{L}\\d])(${monthPattern})\\.?\\s+([0-9]{4})(?![\\p{L}\\d])`, 'gu');
  for (const match of text.matchAll(namedMonth)) add(match, Number(match[2]), months.get(match[1]));
  for (const match of text.matchAll(/(?<![\p{L}\d./-])([0-9]{4})(?![\p{L}\d]|[-./]\d)/gu)) add(match, Number(match[1]));
  if (invalid || !found.length) return undefined;
  const values = [...new Set(found.map(item => item.value))].sort((a, b) => b.length - a.length);
  const mostPrecise = values[0];
  if (!values.every(value => value === mostPrecise || mostPrecise.startsWith(`${value}-`))) return undefined;
  return { date: mostPrecise, places: found.sort((a, b) => a.start - b.start) };
};
const withoutZeros = (comment: string) => comment.replace(/\0/g, ' ');
export const parsePhotoCommentDate = (comment: string): string | undefined => findDate(normalized(withoutZeros(comment)))?.date;

// --- What stands beside the date. These work on small letters without accents.

const listed = (words: string) => words.split(' ');
const GUESSES = listed('cca ca circa okolo kolem asi asik nejspis patrne hadam vraj priblizne zhruba mozno zrejme pravdepodobne snad odhad odhadom odhadnute odhadnuty odhadovane cirka tusim myslim udajne possibly likely estimated est around about approx approximately probably perhaps maybe');
/** guess: the date is unsure. limit: so is a year after it. filler: says nothing without the date. part: the same, but about more than the date. time: worth keeping. */
type Kind = 'guess' | 'limit' | 'filler' | 'part' | 'time';
const kinds = new Map<string, Kind>(([
  ['time', listed('na cez on at during vianoce vianoc vianociach vanoce vanoc vanocich christmas easter velka velku velkej noc noci velikonoce velikonoc velikonocich silvester silvestra silvestr prazdniny prazdnin prazdninach alebo nebo ci or jar jari jarou jaro jare jara leto lete leta letom jesen jeseni jesenou zima zime zimy zimou podzim podzimu spring summer autumn fall winter')],
  ['time', listed('pondelok utorok stredu stvrtok piatok sobotu nedelu pondeli utery ctvrtek patek nedeli monday tuesday wednesday thursday friday saturday sunday')],
  ['time', [...months.keys()]],
  ['guess', [...GUESSES, 'c.']],
  ['limit', listed('pred po do od najneskor najskor nejpozdeji nejdrive before after until till since by')],
  ['filler', listed('v vo ve z zo ze dna in from of the rok roku roce rokom rokem roka roky r year datum date niekedy nekdy sometime tak')],
  ['part', listed('zaciatok zaciatkom zaciatku zacatek zacatkem zacatku koniec koncom konca konec koncem konce polovica polovici polovicou polovina polovine pulka pulce early late mid end beginning middle')],
] as Array<[Kind, string[]]>).flatMap(([kind, words]) => words.map(word => [word, kind] as const)));
const LONGEST_PHRASE = 80; // Enough for what belongs to a date; whole texts would make long ones slow.

/** Reads from the date to the left. `start`: where the words begin that go with the date; `lead`: they are more than a guess; `needsDate`: what stands before them is broken without it. */
const readBefore = (text: string, end: number) => {
  const from = Math.max(0, end - LONGEST_PHRASE), tokens = [...text.slice(from, end).matchAll(/\p{L}+\.?|\S/gu)].reverse();
  let start = end, unsure = false, lead = false, needsDate = false, kept = false, onlyYear = true;
  const kindAt = (index: number): Kind | undefined => {
    const token = tokens[index]?.[0] ?? '', at = tokens[index]?.index ?? 0;
    if ('~≈±'.includes(token || ' ') || token === '?' && /^$|[\s(]/.test(text.charAt(from + at - 1))) return 'guess';
    return kinds.get(token) ?? kinds.get(token.replace('.', ''));
  };
  for (let index = 0; index < tokens.length; index++) {
    const [token] = tokens[index];
    if (token === '(' || token === '[') { kept = true; continue; }
    if (/[,–—-]/.test(token) && kindAt(index + 1) === 'guess') continue;
    if (/[,–—-]/.test(token) && kindAt(index + 1) === 'time') { kept = true; onlyYear = false; continue; } // "asi leto, 1975"
    if (/^(?:rok|roky|rokov|r)\.?$/.test(token) && /\d/.test(tokens[index + 1]?.[0] ?? '')) break; // somebody's age
    if (/^[\d.]$/.test(token) && index) { kept = true; onlyYear = false; continue; } // "asi 12. 7. roku 1975"
    if (token === ':' && ['guess', 'filler'].includes(kindAt(index + 1) ?? '')) continue;
    if (token === ')' && kindAt(index + 1) === 'guess' && tokens[index + 2]?.[0] === '(') index++;
    const kind = kindAt(index);
    if (!kind) break;
    if (tokens[index - 1]?.[0] === ')') index++;
    if (kind === 'guess') unsure = true;
    else if (kind === 'time') onlyYear = false;
    else if (kind !== 'filler' && onlyYear) { needsDate = true; unsure ||= kind === 'limit'; }
    kept ||= kind !== 'guess' && kind !== 'filler';
    if (!kept) { start = from + tokens[index].index; lead ||= kind === 'filler'; }
  }
  return { start, unsure, lead, needsDate };
};

const GUESS_AFTER = `(?:${GUESSES.join('|')}|(?:podla|dle) odhadu|(?:priblizn|odhadovan|neist|nejist)\\p{L}{1,2}(?: (?:datum|rok))?|uncertain)(?!\\p{L})\\.?\\??`;
const PHRASE_ENDS = '(?=[^\\S\\n]*(?:$|[)\\],;.–—\\n]|-\\s))';
const guessesAfter = [
  `(?:[,–—-]\\s*)?(?:\\?+|±(?!\\s*\\d)|[([]\\s*(?:${GUESS_AFTER}|\\?+)\\s*[)\\]])`,
  `(?:[,:–—-]\\s*)?${GUESS_AFTER}${PHRASE_ENDS}`, // "1990 asi na dvore" guesses the place, "1990, asi Eva" the person.
].join('|');
const guessAfter = new RegExp(`^\\s*(?:${guessesAfter})`, 'u'), guessAfterBracket = new RegExp(`^\\s*[)\\]]\\s*(?:${guessesAfter})`, 'u');
const BORN = '(?:narod(?:il[aoi]?|en[yaei]?)|narozen[aiy]?|born)(?!\\p{L})';
/** Such a year is seldom the photo's. */
const birthOrDeathBefore = new RegExp(`(?:(?<!\\p{L})(?:nar|${BORN}|umr\\p{L}+|zomr\\p{L}+|zemr\\p{L}+|died)\\.?(?:\\s+s[ae])?|[*†])[\\s:]*$`, 'u');
/** "odhad podľa účesu", "alebo skôr", "1970-te roky", "± 2 roky": unsure, and not to be separated from the date. */
const remarkAfter = /^(?:-?(?:te|tych|ych)(?!\p{L})|\s*[)\]]?\s*[,:–—-]?\s*\(?\s*(?:odhad|(?:podla|dle)\s+odhad|±|(?:(?:mozno|asi|alebo|nebo|ci|a|aj|i|or|and|maybe|perhaps)\s+){1,3}(?:skor|neskor|drive?|pozdeji|earlier|later)(?!\p{L})))/u;

const isUnsure = (text: string, { start, end }: Place) => {
  const before = readBefore(text, start), after = text.slice(end, end + LONGEST_PHRASE);
  return before.unsure || birthOrDeathBefore.test(text.slice(Math.max(0, before.start - LONGEST_PHRASE), before.start)) || guessAfter.test(after) || guessAfterBracket.test(after) || remarkAfter.test(after)
    || /^jan\s+\d+$/.test(text.slice(start, end)); // or a man's name without its accent
};

// Words that are broken without what follows or stands before them.
const needsDateAfter = new Set(listed('na a aj i az alebo nebo ci medzi ako este uz len nar sa si se som sme ste jsem jsme je su bol bola boli bolo byl byla byli and or to is was were since'));
const verbBeforeDate = new RegExp(`^(?:${BORN}|umr|zomr|zemr|zahyn|postaven|zalozen|kupen|vznik|ozen|vydal|vdal|bral[ai]?$|maturoval|skoncil|zacal|otvoren|died|built|married|founded)`, 'u');
const needsDateBefore = /^(?:a|aj|i|alebo|nebo|ci|az|do|rok|roku|roky|rokov|bol[aio]?|byl[aio]?|sme|som|ste|jsme|jsem|sa|si|se|je|su|and|or|to|was|were|is|we)(?!\p{L})/u;
const isGap = (letter: string, more = '') => /[\s,;:–—/|-]/.test(letter) || more.includes(letter);
const separates = (gap: string) => /\S|\n/.test(gap);

/** `text` is what `raw` is searched as; both have the same length. */
interface Caption { text: string; raw: string }
/** The caption without the date at `place`, or undefined when it might not read well: a year twice is better than a broken sentence. */
const cutDate = ({ text, raw }: Caption, { start, end }: Place): Caption | undefined => {
  let lead = false, needsDate = remarkAfter.test(text.slice(end, end + LONGEST_PHRASE)) && !guessAfter.test(text.slice(end, end + LONGEST_PHRASE)), bracketed = false;
  const takeWords = () => {
    const before = readBefore(text, start);
    start = before.start; lead ||= before.lead; needsDate ||= before.needsDate;
    end += guessAfter.exec(text.slice(end, end + LONGEST_PHRASE))?.[0].length ?? 0;
  };
  takeWords();
  const closing = /^\s*[)\]]/.exec(text.slice(end, end + LONGEST_PHRASE));
  if (closing && '(['.includes(text[start - 1] ?? ' ')) {
    bracketed = true; start--; end += closing[0].length;
    takeWords();
  }
  if (needsDate) return undefined;
  let left = start, right = end;
  while (left && isGap(text[left - 1])) left--;
  while (right < text.length && isGap(text[right], '.!…')) right++;
  const gapBefore = text.slice(left, start), gapAfter = text.slice(end, right), wordsBefore = text.slice(Math.max(0, left - LONGEST_PHRASE), left), wordsAfter = text.slice(right, right + LONGEST_PHRASE);
  const first = !left || /[([]$/.test(wordsBefore), last = right === text.length || /^[)\]]/.test(wordsAfter), sentenceEnds = /[.!?…]$/.test(wordsBefore);
  const word = /(\p{L}+)\.?$/u.exec(wordsBefore)?.[1] ?? '';
  if (/^\s*:?\s*$/.test(gapBefore) && verbBeforeDate.test(word)) return undefined;
  if (!first && !separates(gapBefore)) {
    if (needsDateAfter.has(word) || /[*†+&]$/.test(wordsBefore) || lead && !sentenceEnds || !gapBefore && !bracketed) return undefined;
  }
  if (!last && (separates(gapAfter) ? /^[-/]$/.test(gapAfter) : lead || needsDateBefore.test(wordsAfter) || !gapAfter && !bracketed)) return undefined;
  if (!first && !last && !bracketed && !((separates(gapBefore) || sentenceEnds) && separates(gapAfter))) return undefined;
  const between = first || last ? '' : gapAfter.includes('\n') ? '\n' : sentenceEnds ? gapBefore || ' ' : /[.!…]/.test(gapAfter) || !separates(gapBefore) ? gapAfter || ' ' : gapBefore;
  const cut = (value: string) => value.slice(0, left) + between + value.slice(right);
  return { text: cut(text), raw: cut(raw) };
};

const withoutDates = (caption: Caption, places: Place[]): string => {
  const whole = caption.raw.trim();
  let left: Caption | undefined = caption;
  for (const place of [...places].reverse()) if (!(left = cutDate(left, place))) return whole;
  const rest = left.raw.trim().replace(/^\(([^()]*)\)$/, '$1');
  if (!/[\p{L}\p{N}]/u.test(rest)) return '';
  return /[([]\s*(?:$|[)\]])|^[)\]]/.test(rest) ? whole : rest; // brackets that were not a pair around the date
};

const FIRST_PHOTO = 1826;
const HIDDEN = '¤', hide = (text: string) => HIDDEN.repeat(text.length);
/** The comment as text to search, of the same length, without numbers and names that only look like dates. Undefined when it has a range of years. */
const searchable = (raw: string, presentYear: number): string | undefined => {
  const capitals = !/\p{Ll}/u.test(raw); // Otherwise "Eva Č. 1975" is a name.
  const numbered = raw.replace(/(?<!\p{L})(?:[Čč]\.|[Čč][Íí][Ss](?:\.|[Ll]\p{L})|[Nn][OoRr]\.|[#№])\s*(?:[DdPp]\.\s*)?\d+(?:[./-]\d+)*/gu, number => number.startsWith('Č.') && !capitals ? number : hide(number))
    .replace(/(?<!\d)\d{1,6}(?=\s*(?:m\.\s*n\.|(?:m(?!\.)|km|kg|[Kk]čs?|Sk)(?!\p{L})))/gu, hide);
  const canBeYear = (year: string) => Number(year) >= FIRST_PHOTO && Number(year) <= presentYear;
  for (const [, from, to] of numbered.matchAll(/(?<!\d)(\d{4})\s*[-–—/]\s*(\d{4})(?!\d)/g)) if (canBeYear(from) || canBeYear(to)) return undefined;
  return numbered.replace(/(?<!\d)\d{4}(?!\d)/g, year => canBeYear(year) ? year : hide(year))
    .replace(/\+\/?-/g, sign => '±'.padEnd(sign.length))
    .replace(/(?<!\p{L})(?:ján(?!\p{L})|č(?=\.))/giu, hide)
    .replace(/(?<=[\p{L}.][^\S\n]*)(?<!\p{L})C(?=\.)/gu, hide) // "C. 1975" is a guess, "Eva C." a name
    .replace(/[^\x00-\x7f]/gu, letter => (normalized(letter) + hide(letter)).slice(0, letter.length)).toLowerCase()
    .replace(/(?<!\p{L})c\.(?=\d{4}(?!\d))/gu, '~ ').replace(/(?<=(?<!\p{L})(?:r|cca|ca))\.(?=\d{4}(?!\d))/gu, ' '); // "r.1975"
};

/** The date with what stands beside it: whether it is a guess, and the comment without it, or all of it when it might not read well. */
export const parseCommentDate = (comment: string, presentYear = new Date().getFullYear()): { date: string; unsure: boolean; rest: string } | undefined => {
  const raw = withoutZeros(comment).normalize('NFC'), text = searchable(raw, presentYear), found = text && findDate(text);
  return found ? { date: found.date, unsure: found.places.some(place => isUnsure(text, place)), rest: withoutDates({ text, raw }, found.places) } : undefined;
};

const tagBytes = (tag: unknown): Uint8Array | undefined => {
  if (tag instanceof Uint8Array) return tag;
  if (Array.isArray(tag) && tag.every(value => typeof value === 'number' && value >= 0 && value <= 255)) return new Uint8Array(tag);
};
const exifComment = (tag: unknown) => {
  const bytes = tagBytes(tag);
  return bytes ? userCommentText(bytes, utf8Text, text => text[0] === 0 && text[1] !== 0) : '';
};

export const tiffCommentDate = (page: Record<string, unknown>): string | undefined => {
  const xp = tagBytes(page.t40092);
  // Windows' explicitly entered comment takes precedence over generic scanner
  // descriptions. No TIFF/EXIF DateTime field is a source for a photo date.
  const windowsComment = xp?.length ? utf16Text(xp) : '';
  if (windowsComment) return parsePhotoCommentDate(windowsComment);
  const exif = page.exifIFD && typeof page.exifIFD === 'object' ? page.exifIFD as Record<string, unknown> : page;
  const userComment = exifComment(exif.t37510);
  if (userComment) return parsePhotoCommentDate(userComment);
  const description = Array.isArray(page.t270) && typeof page.t270[0] === 'string' ? page.t270[0].replace(/\0+$/g, '').trim() : '';
  // Some TIFF writers put a date in ImageDescription instead of XPComment.
  // Only accept a standalone date here; scanner descriptions are often dated.
  const remainder = normalized(description).replace(new RegExp(`\\b(?:${monthPattern})\\b`, 'gu'), '').replace(/[\d\s.,/-]/g, '');
  return description && !remainder ? parsePhotoCommentDate(description) : undefined;
};



