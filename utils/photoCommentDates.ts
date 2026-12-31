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

const LONGEST_COMMENT = 65536;
interface Place { start: number; end: number }
/** The date of a normalized text and where it is written, in order. */
const findDate = (text: string): { date: string; places: Place[] } | undefined => {
  if (!text.trim() || text.length > LONGEST_COMMENT) return undefined;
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
  const found: Array<Place & { value: string }> = [], coveredTo = new Map<number, number>();
  let invalid = false;
  const add = (match: RegExpMatchArray, year: number, month?: number, day?: number) => {
    const start = match.index!, end = start + match[0].length;
    if ((coveredTo.get(start) ?? 0) >= end) return;
    if (!validDate(year, month, day)) { invalid = true; return; }
    for (let at = start; at < end; at++) coveredTo.set(at, Math.max(end, coveredTo.get(at) ?? 0));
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
/** `text` is what `raw` is searched as; both have the same length. `capitals`: it has no small letters, so capitals say nothing. */
interface Caption { text: string; raw: string; capitals: boolean }

/** filler: says nothing without the date. limit: a year after it is unsure. part: is broken without the date. time: can stand alone. */
type Kind = 'filler' | 'limit' | 'part' | 'time';
const kinds = new Map<string, Kind>(([
  ['filler', listed('rok roku roky rokov roce rokom rokem roka r year datum date v vo ve z zo ze dna in from of the niekedy nekdy sometime tak podla dle si')],
  ['limit', listed('pred po do od najneskor najskor nejpozdeji nejdrive before after until till since by')],
  ['part', listed('zaciatok zaciatkom zaciatku zacatek zacatkem zacatku koniec koncom konca konec koncem konce polovica polovici polovicou polovina polovine pulka pulce early late mid end beginning middle')],
  ['time', [...months.keys(), ...listed('na cez on at during vianoce vianoc vanoce vanoc christmas easter velka velku velkonocna velikonoce velikonoc turice dusicky fasiangy advent mikulas silvester silvestra silvestr new prazdniny skolsky monday tuesday wednesday thursday friday saturday sunday'),
    ...listed('jar jari jarou jaro jare jara leto lete leta letom jesen jesene jeseni jesenou zima zime zimy zimou podzim podzimu spring summer autumn fall winter')]],
] as Array<[Kind, string[]]>).flatMap(([kind, words]) => words.map(word => [word, kind] as const)));
/** Two letters before a full stop are more often the end of a sentence ("a ja.") than a shortened word. */
const shortest = new Map<string, Kind>([['sk', 'time']]); // "šk. r."
const kindOf = (word: string, shortened: boolean): Kind | undefined => kinds.get(word) ?? (!shortened ? undefined : word.length > 2 ? [...kinds].find(([whole]) => whole.startsWith(word))?.[1] : shortest.get(word));
/** Feasts, holidays, days and family events in all their cases. Apart from `kinds`: these only say what a guess is about, and cut nothing from the rest. */
const timeStem = new RegExp(`^(?:${[
  'vianoc|vanoc|velk(?:a|u|ej|e|y|ou)$|velkono|velikono|stedr|mikulas|silvest|dusic|turic|letnic|fasiang|masopust|advent|hromnic|vsetkych$|vsech$|troch$|tri$|sviat|svat(?:ek|k)|christmas|xmas|easter|whitsun|thanksgiving|hallowe|boxing',
  'prazdnin|dovolenk|nov(?:y|eho|om|em|ym)$|letn|zimn|jarn|jesenn|podzimn|polov|polnoc|pulk|pol$|pul$|polrok|pololet|midsummer|midwinter|skolsk|vikend|tyzd|tyden|tydn|mesiac|mesic|holiday|vacation|weekend|week|month|year|dob(?:y|a|e)$|cas(?:u|y)?$|time$',
  'prv(?:y|a|e|eho|ej|om|ym|ni|niho)$|pondel|utor|uter|stred(?:a|u|y|e)$|stvrt|ctvrt|piat|patek|patk|sobot|nedel|(?:mon|tues|wednes|thurs|fri|satur|sun)days?$|den$|dna$|dni$|dne$|day$|vecer|rano$|rana$|noc(?:i|ou)?$|night|evening|morning',
  'naroden|narozen|birmov|menin|svadb|svatb|krstin|krtin|pohreb|pohrb|promoc|maturit|stuzk|vyroci|dozink|zatv|zni$|hod(?:y|ov|och)$|birthday|wedding|funeral|christening|graduation|anniversar|harvest',
].join('|')})`, 'u');
const isTime = (word: string, shortened: boolean) => kindOf(word, shortened) !== undefined || timeStem.test(word);
const isShortened = (word: string) => !kinds.has(word) && kindOf(word, true) !== undefined;
const LONGEST_PHRASE = 80; // Enough for what is looked at around one place; whole texts would make long ones slow.

const GUESS = '(?:cca|ca|cirka|circa|asik?|nejspis|patrne|hadam|vraj|pribl|priblizn\\p{L}*|zhruba|mozno|zrejme|pravdepodobne|snad|odh|odhad\\p{L}*|tusim|myslim|udajne|neist\\p{L}{1,3}|nejist\\p{L}{1,3}|possibly|likely|estimated|est|approx\\p{L}*|probably|perhaps|maybe|uncertain|roughly|plus minus|viac[- ]menej|vice[- ]mene|give or take|not (?:sure|certain)|nie som si ist\\p{L}|nejsem si jist\\p{L}|presne nevi(?:em|m)|nevi(?:em|m) presne|podla mna|podle me)(?!\\p{L})';
/** These are about places, too. */
const AROUND = '(?:(?:okolo|kolem|around|about)(?!\\p{L})|c(?=\\.))';
const guessWord = new RegExp(`^${GUESS}`, 'u'), aroundWord = new RegExp(`^${AROUND}`, 'u'), endsWithAround = new RegExp(`${AROUND}$`, 'u'), anyGuess = new RegExp(`^(?:${GUESS}|${AROUND})`, 'u');

/** Whether the guess word that ends at `at` may be about the date. In doubt it is. */
const canMeanDate = ({ raw, capitals }: Caption, at: number, around: boolean, dates?: Set<number>): boolean => {
  const next = raw.slice(at, at + LONGEST_PHRASE);
  if (around && next[0] === '.' && !/c/i.test(raw[at - 1]) && /\p{L}\s+\p{L}+$/u.test(raw.slice(Math.max(0, at - LONGEST_PHRASE), at))) return false; // "Deti okolo."
  const [, count = '', noun = '', nounDot] = /^\.?\s*(\d+(?:[,–-]\d+)?)[\s-]*(\p{L}+)(\.?)/u.exec(next) ?? [];
  if (noun.length > 1 && !dates?.has(at + next.search(/\d/)) && (capitals || !/^\p{Lu}/u.test(noun))) {
    const name = normalized(noun), decade = /^(?:t[aey]|tych|ych|tom|tym)$/.test(name) || /^\d0$/.test(count) && /^(?:roky|rokoch|leta|letech)$/.test(name); // "asi 60-te roky", not "asi 2 roky"
    if (!decade && (/^rok(?:y|ov|a)?$/.test(name) || !kindOf(name, Boolean(nounDot)))) return false;
  }
  const [, word, dot = '', following = '', rest = '', secondDot] = (around ? /^\.?\s+(?:the\s+|sv\.\s*)?(\p{L}+)(\.?)\s*(.?)(\p{L}*)(\.?)/u : /^\.?\s+(\p{L}+)(\.?)\s*(.?)/u).exec(next) ?? [];
  // "okolo jazera" is a place; "okolo Evinej svadby" is not.
  if (around) {
    if (/^\.?\s*[\d(]/.test(next)) return true;
    if (!word) return false;
    const first = normalized(word), second = normalized(following + rest), kind = kindOf(second, Boolean(secondDot));
    if ((dot || /^r/.test(first) || first.length > 2) && isTime(first, Boolean(dot))) return true;
    if (dot && first.length > 2) return false; // a sentence that ends, not "pr. pol."
    if (timeStem.test(second)) return true;
    // A month or "rok" may already be the date itself: "Okolo jazera júl 1975", but "okolo teplého júla".
    if (months.has(second) || /^rok/.test(second)) return Boolean(dot) || /(?:ej|eho|ych|ich)$|^(?:toho|te|tom|that|this|my|his|her|our|their)$/.test(first);
    return (kind === 'time' || kind === 'part') && !/^(?:na|cez|on|at|during)$/.test(second);
  }
  if (!word || capitals || !/^\p{Lu}/u.test(word)) return true;
  if (word.length === 1 && dot) return !/\p{Lu}/u.test(following); // "asi E. Vzorová"
  return !/^ján$/i.test(word) && isTime(normalized(word), Boolean(dot));
};

const titles = new Set(listed('sv ul str nam tzv napr ml st ing mudr judr dr mr mrs'));
const endsSentence = ({ text, raw }: Caption, at: number): boolean => {
  if (!(raw[at] === '\n' ? /^\s+\p{Lu}/u : /^.\s+\p{Lu}/u).test(raw.slice(at, at + LONGEST_PHRASE))) return false;
  const word = raw[at] === '.' && /(?:\p{L}+|(?<!\d)\d{1,2})$/u.exec(text.slice(Math.max(0, at - 20), at))?.[0];
  return !word || !(/^(?:\d+|\p{L})$/u.test(word) || titles.has(word) || anyGuess.test(word) || isShortened(word));
};

const guessOrEnd = new RegExp(`(?<!\\p{L})(?:${GUESS}|${AROUND})|[~≈±]|(?<![^\\s(])\\?|[.!?\\n]`, 'gu');
/** Whether a guess stands before a date in its sentence. */
const guessedBefore = (caption: Caption, places: Place[]): boolean => {
  const dates = new Set(places.map(({ start }) => start));
  let guessed = false, next = 0;
  for (const { 0: found, index } of caption.text.matchAll(guessOrEnd)) {
    while (next < places.length && places[next].start < index) if (guessed) return true; else next++;
    if (next === places.length) return false;
    if (/^[.!\n]$/.test(found) || found === '?' && /\S/.test(caption.text[index - 1] ?? ' ') && caption.text[index - 1] !== '(') guessed &&= !endsSentence(caption, index);
    else guessed ||= canMeanDate(caption, index + found.length, aroundWord.test(found), dates);
  }
  return guessed && next < places.length;
};

/** Reads from the date to the left. `start`: where the words begin that go with the date; `lead`: they are more than a guess; `needsDate`: what stands before them is broken without it. */
const readBefore = (text: string, end: number) => {
  const from = Math.max(0, end - LONGEST_PHRASE), tokens = [...text.slice(from, end).matchAll(/\p{L}+\.?|\S/gu)].reverse();
  let start = end, lead = false, needsDate = false, limit = false;
  const wordAt = (index: number) => tokens[index]?.[0] ?? '', kindAt = (index: number) => kindOf(wordAt(index).replace('.', ''), wordAt(index).endsWith('.'));
  for (let index = 0; index < tokens.length; index++) {
    const token = wordAt(index), next = wordAt(index + 1), at = from + tokens[index].index;
    if (/^[,–—-]$/.test(token) && (guessWord.test(next) || next === 'si' && guessWord.test(wordAt(index + 2)))) continue; // "Tuším, že 1975"
    if (token === ':' && (guessWord.test(next) || kindAt(index + 1) === 'filler')) continue;
    if (token === ')' && (next === '?' || anyGuess.test(next)) && wordAt(index + 2) === '(') { index += 2; if (!needsDate) start = from + tokens[index].index; continue; }
    if (/^rok/.test(token) && /(?<![\d.])\d+\s*$/.test(text.slice(from, at))) break; // somebody's age
    const kind = kindAt(index), guess = anyGuess.test(token) && !(token.length > 2 && token.endsWith('.') && aroundWord.test(token) && /^\p{L}/u.test(next)) /* "Deti okolo." */ || /^[~≈±]$/.test(token) || token === '?' && /^$|[\s(]/.test(text.charAt(at - 1));
    if (!guess && (!kind || kind === 'time')) break;
    needsDate ||= kind === 'limit' || kind === 'part'; limit ||= kind === 'limit';
    if (!needsDate) { start = at; lead ||= kind === 'filler'; }
  }
  return { start, lead, needsDate, limit };
};

const GUESS_AFTER = `(?:(?:datum|rok|date|year) (?:je )?)?(?:(?:podla|dle) odhadu|nie (?:je )?ist[eya]|neni jist[eya]|nevi(?:em|m)|tak nejak|(?:alebo|nebo|ci|or) (?:tak|so)|(?:tak |ale )?(?:${GUESS}|${AROUND})(?: (?:datum|rok|date|year))?)(?!\\p{L})\\.?\\??`;
const guessesAfter = [
  `(?:[,–—-]\\s*)?(?:\\?+|±(?!\\s*\\d)|[([]\\s*(?:${GUESS_AFTER}|\\?+)\\s*[)\\]])`,
  `(?:[,:–—-]\\s*)?${GUESS_AFTER}(?=[^\\S\\n]*(?:$|[)\\],;.–—\\n]|-\\s))`, // "1990 asi na dvore" guesses the place, "1990, asi Eva" the person.
].join('|');
const guessAfter = new RegExp(`^\\s*(?:${guessesAfter})`, 'u'), guessAfterBracket = new RegExp(`^\\s*[)\\]]\\s*(?:${guessesAfter})`, 'u');
const guessInBrackets = new RegExp(`^\\s*[([]\\s*(?:${GUESS}|${AROUND})`, 'u'); // "1975 (asi leto)"
const BORN = '(?:narod(?:il[aoi]?|en[yaei]?)|narozen[aiy]?|born)(?!\\p{L})';
/** Such a year is seldom the photo's. */
const birthOrDeathBefore = new RegExp(`(?:(?<!\\p{L})(?:nar|${BORN}|umr\\p{L}+|zomr\\p{L}+|zemr\\p{L}+|died)\\.?(?:\\s+s[ae])?|[*†])[\\s:]*$`, 'u');
/** "odhad podľa účesu", "alebo skôr", "1970-te roky", "± 2 roky": unsure, and not to be separated from the date. */
const remarkAfter = /^(?:-?(?:te|tych|ych|ish)(?!\p{L})|\s*[)\]]?\s*[,:–—-]?\s*\(?\s*(?:odhad|(?:podla|dle)\s+odhad|±|(?:(?:mozno|asi|alebo|nebo|ci|a|aj|i|or|and|maybe|perhaps)\s+){1,3}(?:skor|neskor|drive?|pozdeji|earlier|later)(?!\p{L})))/u;

/** What stands right beside the date; guesses farther before it are found by `guessedBefore`. */
const isUnsure = (caption: Caption, { start, end }: Place): boolean => {
  const { text } = caption, before = readBefore(text, start), after = text.slice(end, end + LONGEST_PHRASE), inBrackets = guessInBrackets.exec(after)?.[0];
  return before.limit || birthOrDeathBefore.test(text.slice(Math.max(0, before.start - LONGEST_PHRASE), before.start)) || guessAfter.test(after) || guessAfterBracket.test(after) || remarkAfter.test(after)
    || inBrackets !== undefined && canMeanDate(caption, end + inBrackets.length, endsWithAround.test(inBrackets))
    || /^jan\s+\d+$/.test(text.slice(start, end)); // or a man's name without its accent
};

// Words that are broken without what follows or stands before them.
const needsDateAfter = new Set(listed('na a aj i az alebo nebo ci medzi ako este uz len nar sa si se som sme ste jsem jsme je su bol bola boli bolo byl byla byli and or to is was were since'));
const verbBeforeDate = new RegExp(`^(?:${BORN}|umr|zomr|zemr|zahyn|postaven|zalozen|kupen|vznik|ozen|vydal|vdal|bral[ai]?$|maturoval|skoncil|zacal|otvoren|died|built|married|founded)`, 'u');
const needsDateBefore = /^(?:a|aj|i|alebo|nebo|ci|az|do|rok|roku|roky|rokov|bol[aio]?|byl[aio]?|sme|som|ste|jsme|jsem|sa|si|se|je|su|and|or|to|was|were|is|we)(?!\p{L})/u;
const isGap = (letter: string, more = '') => /[\s,;:–—/|-]/.test(letter) || more.includes(letter);
const separates = (gap: string) => /\S|\n/.test(gap);

/** The caption without the date at `place`, or undefined when it might not read well: a year twice is better than a broken sentence. */
const cutDate = ({ text, raw, capitals }: Caption, { start, end }: Place): Caption | undefined => {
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
  const first = !left || /[([]$/.test(wordsBefore), last = right === text.length || /^[)\]]/.test(wordsAfter);
  const word = /(\p{L}+)\.?$/u.exec(wordsBefore)?.[1] ?? '', sentenceEnds = /[.!?…]$/.test(wordsBefore) && !isShortened(word); // "šk."
  if (/^\s*:?\s*$/.test(gapBefore) && verbBeforeDate.test(word)) return undefined;
  if (!first && !separates(gapBefore)) {
    if (needsDateAfter.has(word) || /[*†+&]$/.test(wordsBefore) || lead && !sentenceEnds || !gapBefore && !bracketed) return undefined;
  }
  if (!last && (separates(gapAfter) ? /^[-/]$/.test(gapAfter) : lead || needsDateBefore.test(wordsAfter) || !gapAfter && !bracketed)) return undefined;
  if (!first && !last && !bracketed && !((separates(gapBefore) || sentenceEnds) && separates(gapAfter))) return undefined;
  const between = first || last ? '' : gapAfter.includes('\n') ? '\n' : sentenceEnds ? gapBefore || ' ' : /[.!…]/.test(gapAfter) || !separates(gapBefore) ? gapAfter || ' ' : gapBefore;
  const cut = (value: string) => value.slice(0, left) + between + value.slice(right);
  return { text: cut(text), raw: cut(raw), capitals };
};

const MOST_DATES = 20; // Each one copies the text.
const withoutDates = (caption: Caption, places: Place[]): string => {
  const whole = caption.raw.trim();
  if (places.length > MOST_DATES) return whole;
  let left: Caption | undefined = caption;
  for (const place of [...places].reverse()) if (!(left = cutDate(left, place))) return whole;
  const rest = left.raw.trim().replace(/^\(([^()]*)\)$/, '$1');
  if (!/[\p{L}\p{N}]/u.test(rest)) return '';
  return /[([]\s*(?:$|[)\]])|^[)\]]/.test(rest) ? whole : rest; // brackets that were not a pair around the date
};

const FIRST_PHOTO = 1826;
const HIDDEN = '¤', hide = (text: string) => HIDDEN.repeat(text.length);
/** The comment as text to search, of the same length, without numbers and names that only look like dates. Undefined when it has a range of years. */
const searchable = (raw: string, capitals: boolean, presentYear: number): string | undefined => {
  // "Eva Č. 1975" is a name, "Foto Č. 1975" a number.
  const numbered = raw.replace(/(?<!\p{L})(?:[Čč]\.|[Čč][Íí][Ss](?:\.|[Ll]\p{L})|[Nn][OoRr]\.|[#№])\s*(?:[DdPp]\.\s*)?\d+(?:[./-]\d+)*/gu, (number: string, at: number) =>
    number.startsWith('Č.') && !capitals && !/(?:^|(?<!\p{L})(?:fot(?:o|k[aeuy]|kou|ografi[aeiu])|album\p{L}*|dom[euy]?|neg\p{L}*|obr|obraz[eu]?|obr[aá]z[eo]k|obr[aá]zk[auy]|sn[ií]m\p{L}*|chat[aeuy])\.?)\s*$/iu.test(raw.slice(Math.max(0, at - 20), at)) ? number : hide(number))
    .replace(/(?<!\d)\d{1,6}(?=\s*(?:m\.\s*n\.|m\.\s?[)\]]|(?:m(?!\.)|km|kg|[Kk]čs?|Sk)(?!\p{L})))/gu, hide);
  const canBeYear = (year: string) => Number(year) >= FIRST_PHOTO && Number(year) <= presentYear;
  for (const [, from, to] of numbered.matchAll(/(?<!\d)(\d{4})\s*[-–—/]\s*(\d{4})(?!\d)/g)) if (canBeYear(from) || canBeYear(to)) return undefined;
  return numbered.replace(/(?<!\d)\d{4}(?!\d)/g, year => canBeYear(year) ? year : hide(year))
    .replace(/\+\/?-/g, sign => '±'.padEnd(sign.length))
    .replace(/(?<!\p{L})(?:ján(?!\p{L})|č(?=\.))/giu, hide)
    .replace(/(?<!\p{L})C(?=\.)/gu, (letter: string, at: number, text: string) => /[\p{L}.][^\S\n]*$/u.test(text.slice(Math.max(0, at - 20), at)) ? hide(letter) : letter) // "C. 1975" is a guess, "Eva C." a name
    .replace(/[^\x00-\x7f]/gu, letter => (normalized(letter) + hide(letter)).slice(0, letter.length)).toLowerCase()
    .replace(/(?<!\p{L})c\.(?=\d{4}(?!\d))/gu, '~ ').replace(/(?<=(?<!\p{L})(?:r|cca|ca))\.(?=\d{4}(?!\d))/gu, ' '); // "r.1975"
};

/** The date with what stands beside it: whether it is a guess, and the comment without it, or all of it when it might not read well. */
export const parseCommentDate = (comment: string, presentYear = new Date().getFullYear()): { date: string; unsure: boolean; rest: string } | undefined => {
  if (comment.length > LONGEST_COMMENT) return undefined;
  const raw = withoutZeros(comment).normalize('NFC'), capitals = !/\p{Ll}/u.test(raw), text = searchable(raw, capitals, presentYear), found = text && findDate(text);
  if (!found) return undefined;
  const caption = { text, raw, capitals };
  return { date: found.date, unsure: guessedBefore(caption, found.places) || found.places.some(place => isUnsure(caption, place)), rest: withoutDates(caption, found.places) };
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



