import type { FileDetails, Language, Photo } from '../types';
import type { FileMetadata } from './fileMetadata';
import { FROM_FILE, shownScanId } from './fileSource';
import { normalizePersonName, personNameKey } from './people';
import { parseCommentDate } from './photoCommentDates';
import { foldText } from './textSearch';

export { FROM_FILE, shownScanId };
/** What people can change; the file's own texts stay as they were. */
export const EDITABLE = ['path', 'originalScan', 'printSize', 'back'] as const;
export type EditableDetail = typeof EDITABLE[number];

export const detailsOfShownScan = (photo: Photo): FileDetails | undefined => photo.fileDetails?.[shownScanId(photo)];
/** The photo with what somebody entered for one of its scans. An empty text removes the field. */
export const withDetail = (photo: Photo, scanId: string, field: EditableDetail, value: string): Photo => {
  const details: FileDetails = { ...photo.fileDetails?.[scanId], [field]: value };
  if (!value.trim()) delete details[field];
  if (field === 'printSize') delete details.printSizeCalculated;
  return { ...photo, fileDetails: { ...photo.fileDetails, [scanId]: details } };
};

const printSizeOf = (one: number, other: number) => `${[one, other].sort((a, b) => a - b).map(side => String(side).replace('.', ',')).join(' × ')} cm`;
const LONGEST_SIDE = 200;
/** "9x13 cm (podľa skenu)" as "9 × 13 cm"; without a unit it is in centimetres. Pixels, inches and what is too large are no print size. */
const writtenPrintSize = (text: string) => {
  const [, one, ownUnit, other, unit = ownUnit ?? 'cm'] = /(?<![\d.,])(\d{1,4}(?:[.,]\d+)?)\s*(cm|mm)?\s*[x×*]\s*(\d{1,4}(?:[.,]\d+)?)(?![\d.,]*\d)\s*(\p{L}+|["″'])?/iu.exec(text) ?? [];
  if (!one || !/^[cm]m$/i.test(unit)) return undefined;
  const centimetres = (side: string, sideUnit: string) => Number(side.replace(',', '.')) / (/^mm$/i.test(sideUnit) ? 10 : 1);
  const sides = [centimetres(one, ownUnit ?? unit), centimetres(other, unit)] as const;
  return sides.every(side => side > 0 && side <= LONGEST_SIDE) ? printSizeOf(...sides) : undefined;
};
const calculatedPrintSize = ({ pixels, dpi }: FileMetadata) => {
  if (!pixels || !dpi || Math.min(dpi.x, dpi.y) < 150) return undefined; // 72 and 96 are only what programs write by default
  const sides = [pixels.width / dpi.x, pixels.height / dpi.y].map(inches => Math.round(inches * 2.54));
  return sides.every(side => side > 0) ? printSizeOf(sides[0], sides[1]) : undefined;
};

// "Vzorov?" or "Vzorov (?)"
const unsureMark = /(?:\?+|\(\?+\))$/;
export const isUnsure = (value: string) => unsureMark.test(value);
export const withoutMark = (value: string) => value.replace(unsureMark, '').trim();
/** The "?" of an unsure name at its end, also when years were written after it: "Ján Vzor? (1920)". */
const writtenName = (value: string) => {
  const [, name = value, mark, years = ''] = /^(.*?)\s*(\?+|\(\?+\))\s*(\([^()]*\d[^()]*\))?$/.exec(value) ?? [], whole = normalizePersonName(`${name} ${years}`);
  return whole && mark ? `${whole}?` : whole;
};

/**
 * The app's own words in a picture file: keywords, how the lines start that a download adds to the comment (downloadDetails.ts), and
 * what stands there instead of a date, so that nobody takes a year in the other texts for it. Downloads write one language, uploads read all.
 */
export const LABELS = {
  sk: {
    place: 'Miesto', person: 'Osoba', series: 'Séria', printSize: 'Formát', originalScan: 'pôvodný sken', estimated: 'dátum odhadnutý', photoId: 'Family Time Box foto',
    date: 'Dátum', back: 'Na rube', original: 'Pôvodný komentár', claudes: 'Komentár (doplnil Claude)', noDate: 'neznámy',
  },
  en: {
    place: 'Place', person: 'Person', series: 'Series', printSize: 'Print size', originalScan: 'original scan', estimated: 'date estimated', photoId: 'Family Time Box photo',
    date: 'Date', back: 'On the back', original: 'Original comment', claudes: 'Comment (added by Claude)', noDate: 'unknown',
  },
} satisfies Record<Language, object>;
type Labels = Record<keyof typeof LABELS.sk, string>;
const everyLanguage: Labels[] = Object.values(LABELS);
const meanings = new Map(everyLanguage.flatMap(labels => Object.entries(labels).map(([meaning, label]) => [foldText(label), meaning])));

/** What the keywords of the scans mean, in any language. A place and a name keep the "?" of an unsure one; with two different places there is none. */
export const keywordParts = (keywords: string[] = []): { place?: string; people: string[]; series?: string; printSize?: string; originalScan?: string; estimated: boolean; photoId?: string; other: string[] } => {
  const places = new Map<string, string>(), people = new Map<string, string>(), found: { series?: string; printSize?: string; originalScan?: string; photoId?: string } = {}, other: string[] = [];
  let estimated = false;
  for (const keyword of keywords) {
    const colon = keyword.indexOf(':'), label = foldText(colon < 0 ? keyword : keyword.slice(0, colon)), meaning = meanings.get(label), value = colon < 0 ? '' : keyword.slice(colon + 1).trim();
    if (colon < 0 && meaning === 'estimated') estimated = true;
    else if (colon < 0) other.push(keyword);
    else if (meaning === 'place') {
      const key = foldText(withoutMark(value));
      if (key && (!places.has(key) || isUnsure(value))) places.set(key, value);
    } else if (meaning === 'person') {
      const name = writtenName(value), key = personNameKey(withoutMark(name)), before = people.get(key);
      if (key && !before) people.set(key, name); else if (before && isUnsure(name) && !isUnsure(before)) people.set(key, `${before}?`);
    } else if (meaning === 'series') found.series ??= value || undefined;
    else if (meaning === 'originalScan') found.originalScan ??= value || undefined;
    else if (meaning === 'photoId') found.photoId ??= value || undefined;
    else {
      const size = meaning === 'printSize' ? writtenPrintSize(value) : undefined;
      if (size) found.printSize ??= size;
      else other.push(keyword);
    }
  }
  const [place] = places.size === 1 ? places.values() : [];
  return { ...withoutEmpty({ place, ...found }), people: [...people.values()], estimated, other };
};

/** Without empty fields, which the cloud database refuses. */
const withoutEmpty = <T extends object>(fields: T): T => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== '')) as T;

export const toFileDetails = (metadata: FileMetadata, fileName: string): FileDetails => {
  const { title, comment, commentSource, subject, author, keywords, taken, camera, gps, software = '' } = metadata, { originalScan, printSize } = keywordParts(keywords);
  const calculated = printSize ? undefined : calculatedPrintSize(metadata);
  return withoutEmpty<FileDetails>({
    fileName, originalScan, printSize: printSize ?? calculated, printSizeCalculated: calculated ? true : undefined,
    title, comment, commentSource, subject, author, keywords: keywords.length ? keywords : undefined, taken, camera, gps, byClaude: /metadata by claude/i.test(software) || undefined,
  });
};

/** What cameras and scanners write where people would describe the photo. */
export const isDeviceText = (text: string) => /^(?:(?:epson|hp scanjet|canoscan)\b.*|creator: ?gd-jpeg.*|sony dsc|(?:[a-z]+ ){0,2}digital (?:still )?camera|samsung camera pictures|exif[ _]jpeg.*)$/.test(foldText(text));

const startsLine = (languages: Labels[]) => new RegExp(`^(?:${languages.flatMap(({ date, back, original, claudes }) => [date, back, original, claudes]).join('|').replace(/[()]/g, '\\$&')}):`, 'm');
const labelled = startsLine(everyLanguage);
/** A text for such a comment: a space goes before its further lines that look like the app's own, so that they are not taken for them. */
export const withoutLabels = (text: string) => text.split('\n').map((line, at) => at && labelled.test(line) ? ` ${line}` : line).join('\n');
/** The scan agent wrote the keyword into many scans, too, so a label is needed as well. A file with Claude's mark was not written by the app. */
export const composedByApp = ({ comment = '', keywords, byClaude }: FileDetails) => !byClaude && labelled.test(comment) && Boolean(keywordParts(keywords).photoId);
/** The labels to look for in a comment of the app: those of the language it was written in, so that a line of the description like one of another language stays there. */
export const labelsIn = ({ comment, keywords = [] }: FileDetails): Labels[] => {
  const own = everyLanguage.find(({ date, photoId }) => `\n${comment}`.includes(`\n${date}:`) && keywords.some(keyword => foldText(keyword).startsWith(foldText(photoId))));
  return own ? [own] : everyLanguage;
};
/** What a comment of the app says: the description before the first label, and the date, if the photo had one. Years in the other lines are about something else. */
const downloadedTexts = (details: FileDetails): { description: string; date?: ReturnType<typeof parseCommentDate> } | undefined => {
  if (!composedByApp(details)) return undefined;
  const labels = labelsIn(details), label = startsLine(labels), isDate = (line: string) => labels.some(({ date }) => line.startsWith(`${date}:`));
  const lines = details.comment!.split(/\r?\n/), first = lines.findIndex(line => label.test(line)), other = lines.findIndex(line => label.test(line) && !isDate(line));
  const line = lines.slice(0, other < 0 ? undefined : other).filter(isDate).at(-1) ?? lines.find(isDate), said = line?.slice(line.indexOf(':') + 1).trim(), undated = labels.some(({ noDate }) => said === noDate), date = said && !undated && parseCommentDate(said) || undefined;
  if (line && !undated && date?.rest !== '') return undefined; // the app writes nothing else there
  return { description: lines.slice(0, first).join('\n').trim(), date };
};

/** Only the comment's date is taken as said, and that of a title which is nothing else as a guess; the rest waits for somebody to confirm it. */
export const suggestionsFromFile = (details: FileDetails): Pick<Photo, 'dateOfPhoto' | 'description'> & Partial<Pick<Photo, 'location' | 'unconfirmed' | 'aiMetadata'>> => {
  const { place = '', estimated } = keywordParts(details.keywords);
  const [title, comment] = [details.title, details.comment].map(text => text && !isDeviceText(text) ? text.trim() : '');
  // A scanner's own text may hold a year that is not the photo's, so there it has to be nothing but a date.
  const own = downloadedTexts(details), found = own ? own.date : parseCommentDate(comment), dated = own || details.commentSource !== 'ImageDescription' || found?.rest === '' ? found : undefined;
  const inTitle = parseCommentDate(title), titleDate = !own && !dated && inTitle?.rest === '' ? inTitle : undefined, cameraDate = dated || titleDate ? undefined : details.taken?.slice(0, 10);
  const titleSays = title && inTitle?.rest !== '' ? title : '';
  const description = titleSays || (own ? own.description : dated ? dated.rest : comment), location = withoutMark(place);
  const unconfirmed = { ...(titleDate || dated && (dated.unsure || estimated) ? { date: true } : {}), ...(location && isUnsure(place) ? { location: true } : {}) };
  const suggestion = (value: string) => ({ value, sourcePhotoIds: [], suggestedBy: FROM_FILE });
  const aiMetadata = { ...(cameraDate ? { dateOfPhoto: suggestion(cameraDate) } : {}), ...(location ? { location: suggestion(location) } : {}), ...(description ? { description: suggestion(description) } : {}) };
  return {
    dateOfPhoto: (dated ?? titleDate)?.date ?? cameraDate ?? '', description, ...(location ? { location } : {}),
    ...(Object.keys(unconfirmed).length ? { unconfirmed } : {}), ...(Object.keys(aiMetadata).length ? { aiMetadata } : {}),
  };
};

/** What a new photo gets from its file. The one name in it waits until the faces are known. */
export const newPhotoFrom = (id: string, details: FileDetails, automatic: boolean): Partial<Photo> => ({
  ...suggestionsFromFile(details), fileDetails: { [shownScanId({ id })]: details },
  ...(keywordParts(details.keywords).people.length === 1 ? { autoSuggestions: { faces: automatic, metadata: automatic, file: true } } : {}),
});

/** Names may have years typed after them on the photo: "Ján Vzor (1920)". */
export const withoutYears = (name: string) => name.replace(/\s*\([\s\d*†?–-]+\)\s*$/, '');
export const nameKey = (name: string) => personNameKey(withoutYears(name));
/** The people the file names who are not on the photo, not even as a suggestion. An unsure name has its "?". */
export const namesNotOnPhoto = (photo: Photo, details: FileDetails): string[] => {
  const present = new Set([...photo.people || [], ...(photo.faceTags || []).map(({ name }) => name)].map(nameKey));
  return keywordParts(details.keywords).people.filter(name => !present.has(nameKey(withoutMark(name))));
};
