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

// All patterns below are for normalized text: small letters without accents.
const WORD = '(?<![\\p{L}\\p{N}])', GUESS_WORD = '(?:cca|ca|circa|okolo|asi|priblizne)\\.?';
const GUESS = `(?:${WORD}${GUESS_WORD}|[~≈]|(?<![^\\s(])\\?)`;
// "v roku" before a year: it goes together with the date, or not at all.
const LEAD = `(?:${WORD}(?:(?:v|vo|z|zo|dna|in|from)\\s+(?:(?:roku|rok|r\\.)\\s*)?|(?:roku|rok|r\\.)\\s*))`;
const guessBefore = new RegExp(`${GUESS}\\)?\\s*\\(?${LEAD}?(?:(?:jar|jari|leto|lete|leta|jesen|jeseni|zima|zime|zimy)\\s+)?$`, 'u');
// "1990 asi na dvore" guesses the place.
const GUESS_AFTER = `${GUESS_WORD}(?=[^\\S\\n]*(?:$|[)\\],;.–—\\n]))`;
const guessAfter = new RegExp(`^\\s*[)\\]]?\\s*(?:[–—-]\\s*)?\\(?(?:\\?|${GUESS_AFTER})`, 'u');
const datePrefix = new RegExp(`(${LEAD})?(?:(?:\\(${GUESS}\\)|${GUESS})\\s*)?(${LEAD})?$`, 'u');
const dateSuffix = new RegExp(`^\\s*(?:\\((?:\\?+|${GUESS_WORD})\\)|\\?+|${GUESS_AFTER})`, 'u');
// Words that need the date beside them.
const needsDateAfter = new RegExp(`(?:${WORD}(?:od|do|po|pred|na|a|az|alebo|medzi|nar|narodeny|narodena|of|since|until|before|after|and|or|to)\\.?|[*†+&])$`, 'u');
const needsDateBefore = /^(?:a|aj|alebo|ci|az|do|rok|roku|bol[aio]?|sme|som|ste|sa|si|je|su|and|or|to|was|were|is|we)(?![\p{L}\p{N}])/u;
const isGap = (letter: string, more = '') => /[\s,;:–—/|-]/.test(letter) || letter !== '' && more.includes(letter);
const LONGEST_PHRASE = 60; // Enough for all of the above; whole texts would make long ones slow.

/** The text without the date at `place`, or undefined when it would not read well. `text` and `raw` have the same length. */
const cutDate = ({ text, raw }: { text: string; raw: string }, place: Place): { text: string; raw: string } | undefined => {
  let { start, end } = place, hasLead = false, bracketed = false;
  const takeGuessAndLead = () => {
    const before = datePrefix.exec(text.slice(Math.max(0, start - LONGEST_PHRASE), start))!;
    hasLead ||= Boolean(before[1] || before[2]);
    start -= before[0].length;
    end += dateSuffix.exec(text.slice(end, end + LONGEST_PHRASE))?.[0].length ?? 0;
  };
  takeGuessAndLead();
  const closing = /^\s*[)\]]/.exec(text.slice(end, end + LONGEST_PHRASE));
  if (closing && '(['.includes(text[start - 1] ?? ' ')) {
    bracketed = true; start--; end += closing[0].length;
    takeGuessAndLead();
  }
  let left = start, right = end;
  while (left && isGap(text[left - 1])) left--;
  while (right < text.length && isGap(text[right], '.!…')) right++;
  const gapBefore = text.slice(left, start), gapAfter = text.slice(end, right), wordsBefore = text.slice(Math.max(0, left - LONGEST_PHRASE), left);
  const first = !left || /[([]$/.test(wordsBefore), last = right === text.length || /[)\]]/.test(text[right]), sentenceEnds = /[.!?…]$/.test(wordsBefore);
  const separates = (gap: string) => /[^\s]|\n/.test(gap);
  if (!first && !separates(gapBefore) && (needsDateAfter.test(wordsBefore) || !sentenceEnds && hasLead || !gapBefore && !bracketed)) return undefined;
  if (!last && (separates(gapAfter) ? /^[-/]$/.test(gapAfter) : hasLead || needsDateBefore.test(text.slice(right, right + LONGEST_PHRASE)) || !gapAfter && !bracketed)) return undefined;
  if (!first && !last && !bracketed && !((separates(gapBefore) || sentenceEnds) && separates(gapAfter))) return undefined;
  const between = first || last ? '' : gapAfter.includes('\n') ? '\n' : sentenceEnds ? gapBefore || ' ' : /[.!…]/.test(gapAfter) || !separates(gapBefore) ? gapAfter || ' ' : gapBefore;
  const cut = (value: string) => value.slice(0, left) + between + value.slice(right);
  return { text: cut(text), raw: cut(raw) };
};

const withoutDates = (raw: string, text: string, places: Place[]): string => {
  if (text.length !== raw.length) return raw.trim(); // Rare letters; the places are not those of the raw text.
  let left: ReturnType<typeof cutDate> = { text, raw };
  for (const place of [...places].reverse()) if (!(left = cutDate(left, place))) return raw.trim();
  const rest = left.raw.trim().replace(/^\(([^()]*)\)$/, '$1');
  if (!/[\p{L}\p{N}]/u.test(rest)) return '';
  return /[([]\s*(?:$|[)\]])|^[)\]]/.test(rest) ? raw.trim() : rest; // brackets that were not a pair around the date
};

/** The date with what stands beside it: whether it is a guess, and the comment without it, or all of it when it would not read well. */
export const parseCommentDate = (comment: string): { date: string; unsure: boolean; rest: string } | undefined => {
  const raw = withoutZeros(comment).normalize('NFC'), text = normalized(raw), found = findDate(text);
  if (!found) return undefined;
  const unsure = found.places.some(({ start, end }) => guessBefore.test(text.slice(Math.max(0, start - LONGEST_PHRASE), start)) || guessAfter.test(text.slice(end, end + LONGEST_PHRASE)));
  return { date: found.date, unsure, rest: withoutDates(raw, text, found.places) };
};

/** Whether a text is nothing but a date. `guess`: words for an unsure one may stand with it. */
export const isOnlyDate = (text: string, guess = false): boolean => {
  const plain = normalized(text), words = guess ? plain.replace(new RegExp(`${WORD}${GUESS_WORD}(?![\\p{L}\\p{N}])|[~≈?()]`, 'gu'), '') : plain;
  return !words.replace(new RegExp(`\\b(?:${monthPattern})\\b`, 'gu'), '').replace(/[\d\s.,/-]/g, '');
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
  return description && isOnlyDate(description) ? parsePhotoCommentDate(description) : undefined;
};



