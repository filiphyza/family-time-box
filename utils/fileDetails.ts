import type { FileDetails, Photo } from '../types';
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

/** What the keywords of the scans mean. A place and a name keep the "?" of an unsure one; with two different places there is none. */
export const keywordParts = (keywords: string[] = []): { place?: string; people: string[]; series?: string; printSize?: string; originalScan?: string; estimated: boolean; photoId?: string; other: string[] } => {
  const places = new Map<string, string>(), people = new Map<string, string>(), found: { series?: string; printSize?: string; originalScan?: string; photoId?: string } = {}, other: string[] = [];
  let estimated = false;
  for (const keyword of keywords) {
    const colon = keyword.indexOf(':'), label = foldText(colon < 0 ? keyword : keyword.slice(0, colon)), value = colon < 0 ? '' : keyword.slice(colon + 1).trim();
    if (colon < 0 && label === 'datum odhadnuty') estimated = true;
    else if (colon < 0) other.push(keyword);
    else if (label === 'miesto') {
      const key = foldText(withoutMark(value));
      if (key && (!places.has(key) || isUnsure(value))) places.set(key, value);
    } else if (label === 'osoba') {
      const name = writtenName(value), key = personNameKey(withoutMark(name)), before = people.get(key);
      if (key && !before) people.set(key, name); else if (before && isUnsure(name) && !isUnsure(before)) people.set(key, `${before}?`);
    } else if (label === 'seria') found.series ??= value || undefined;
    else if (label === 'povodny sken') found.originalScan ??= value || undefined;
    else if (label === 'family time box foto') found.photoId ??= value || undefined;
    else {
      const size = label === 'format' ? writtenPrintSize(value) : undefined;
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

/** How the lines start that a download adds to the comment (downloadDetails.ts). */
export const DATE_LABEL = 'Dátum:', BACK_LABEL = 'Na rube:', ORIGINAL_LABEL = 'Pôvodný komentár:', CLAUDES_LABEL = 'Komentár (doplnil Claude):';
/** The date line of a comment that the app wrote. Years in the other lines are about something else. `rest`: the description, which stands before it. */
const downloadedDate = ({ comment = '', keywords }: FileDetails): ReturnType<typeof parseCommentDate> => {
  if (!keywordParts(keywords).photoId) return undefined;
  const lines = comment.split(/\r?\n/), next = lines.findIndex(line => [BACK_LABEL, ORIGINAL_LABEL, CLAUDES_LABEL].some(label => line.startsWith(label)));
  const own = lines.slice(0, next < 0 ? undefined : next), at = own.map(line => line.startsWith(DATE_LABEL)).lastIndexOf(true), found = at < 0 ? undefined : parseCommentDate(own[at].slice(DATE_LABEL.length));
  return found?.rest === '' ? { ...found, rest: own.slice(0, at).join('\n').trim() } : undefined;
};

/** Only the comment's date is taken as said, and that of a title which is nothing else as a guess; the rest waits for somebody to confirm it. */
export const suggestionsFromFile = (details: FileDetails): Pick<Photo, 'dateOfPhoto' | 'description'> & Partial<Pick<Photo, 'location' | 'unconfirmed' | 'aiMetadata'>> => {
  const { place = '', estimated } = keywordParts(details.keywords);
  const [title, comment] = [details.title, details.comment].map(text => text && !isDeviceText(text) ? text.trim() : '');
  // A scanner's own text may hold a year that is not the photo's, so there it has to be nothing but a date.
  const own = downloadedDate(details), found = own ?? parseCommentDate(comment), dated = own || details.commentSource !== 'ImageDescription' || found?.rest === '' ? found : undefined;
  const inTitle = parseCommentDate(title), titleDate = !dated && inTitle?.rest === '' ? inTitle : undefined, cameraDate = dated || titleDate ? undefined : details.taken?.slice(0, 10);
  const titleSays = title && inTitle?.rest !== '' ? title : '';
  const description = titleSays || (dated ? dated.rest : comment), location = withoutMark(place);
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
