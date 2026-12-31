import type { FileDetails, Photo } from '../types';
import { isAiMetadata } from './aiMetadata';
import { BACK_LABEL, CLAUDES_LABEL, composedByApp, DATE_LABEL, detailsOfShownScan, isDeviceText, isUnsure, keywordParts, NO_DATE, ORIGINAL_LABEL, withoutLabels, withoutYears } from './fileDetails';
import { formatPartialDate, isPartialDate, markUnconfirmed } from './partialDates';
import { personNameKey } from './people';
import { idKey, isUnconfirmedPerson, nameKey, resolveFaceTag, type PeopleDirectory, type PeopleIndex, type PhotoPerson } from './personDirectory';
import { parseCommentDate } from './photoCommentDates';
import { faceAt, faceCenter } from './recognizedFaces';
import { inside, intoFrame, type Point } from './restoredFrame';
import { foldText } from './textSearch';

/** What a downloaded picture says about itself. The keywords and labels are Slovak, as in the family's scans, so that an upload understands them. */
export interface DownloadDetails {
  title?: string; comment?: string; keywords: string[]; author?: string; subject?: string;
  taken?: string; // 'YYYY:MM:DD HH:mm:ss'
  date?: string; // YYYY, YYYY-MM or YYYY-MM-DD
  place?: string; people: string[]; camera?: FileDetails['camera']; gps?: FileDetails['gps'];
  /** Middle and size from 0 to 1, as the picture is seen. No size: nobody detected a face there. */
  faces: { name: string; x: number; y: number; width?: number; height?: number }[];
  imported?: { title?: string; comment?: string; keywords?: string[] };
  enhanced: boolean;
}

// Not after "5.", "E." or a shortened word; and only before a capital or a number.
const sentenceEnd = /\n|(?:[!?…]+|\.{2,}|(?<!(?<![\p{L}\d])(?:\p{L}|\d{1,2}|[Ss]v|[Uu]l|[Nn]ám|[Tt]zv|[Nn]apr|[Rr]od|[Nn]ar|[Cc]ca|[Oo]br|[Ii]ng|[Mm]gr|MUDr|JUDr|[Dd]r|[Ss]t|[Mm]l))\.)["“”)»]*(?=\s+["„“(«»]?[\p{Lu}\d])/u;
const firstSentence = (text: string) => { const end = sentenceEnd.exec(text); return end ? text.slice(0, end.index + end[0].length).trim() : text; };

const words = (text: string) => foldText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const saysAlready = (held: string[], text: string) => !words(text) || held.some(other => ` ${words(other)} `.includes(` ${words(text)} `));
const withMark = (value: string, unsure?: boolean) => value && unsure && !isUnsure(value) ? `${value}?` : value;
const withoutEmpty = <T extends object>(fields: T): T => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== '')) as T;

/**
 * Without the names that only a suggestion brought. A name the family entered stays, also when its face is a guess or a suggestion
 * had brought it before: then it has a time in taggedAt, or an id in personIds. The id of a suggested tag says nothing there:
 * `relinker` adds it when a namesake joins the tree.
 */
const withoutSuggestedPeople = (photo: Photo, { byId, byName }: PeopleIndex): Photo => {
  const tags = photo.faceTags || [], faceTags = tags.filter(tag => !tag.aiSuggested), confirmed = new Set(faceTags.map(({ name }) => personNameKey(name)));
  const brought = new Set(tags.filter(tag => tag.aiSuggested && tag.aiAddedPerson).map(({ name }) => personNameKey(name)));
  for (const id of photo.personIds || []) if (byId.has(id) && !tags.some(tag => tag.aiSuggested && tag.personId === id)) confirmed.add(personNameKey(byId.get(id)!.name));
  const byHand = (name: string) => [nameKey(name), ...(byName.get(personNameKey(name)) || []).map(({ id }) => idKey(id))].some(key => photo.taggedAt?.[key] !== undefined);
  return { ...photo, faceTags, people: (photo.people || []).filter(name => !brought.has(personNameKey(name)) || confirmed.has(personNameKey(name)) || byHand(name)) };
};

/** The comment the file came with. That of an earlier download holds it after a label, among texts of the app. */
const originalComment = (details: FileDetails): { label: string; text: string } | undefined => {
  const { comment = '', byClaude } = details, startOf = (label: string) => `\n${comment}`.indexOf(`\n${label} `);
  if (!composedByApp(details)) return { label: byClaude ? CLAUDES_LABEL : ORIGINAL_LABEL, text: comment.trim() };
  const [label] = [ORIGINAL_LABEL, CLAUDES_LABEL].filter(label => startOf(label) >= 0).sort((a, b) => startOf(a) - startOf(b));
  return label ? { label, text: comment.slice(startOf(label) + label.length).trim() } : undefined;
};

const facesOn = (photo: Photo, nameOf: (person: PhotoPerson) => string, directory: PeopleDirectory, enhanced: boolean): DownloadDetails['faces'] => {
  const frame = enhanced ? photo.restoredFrame : undefined, place = (point: Point) => frame ? intoFrame(point, frame) : { x: point.x, y: point.y };
  return photo.faceTags.flatMap(tag => {
    const name = nameOf(resolveFaceTag(tag, photo, directory.index)), face = faceAt(photo, tag), middle = place(face ? faceCenter(face) : tag);
    if (inside(middle.x) !== middle.x || inside(middle.y) !== middle.y) return []; // cropped away
    if (!face) return [{ name, x: middle.x / 100, y: middle.y / 100 }];
    // Opposite corners, in any order after a turn; what lies over the edge is cut.
    const one = place(face), other = place({ x: face.x + face.width, y: face.y + face.height });
    const [left, right] = [one.x, other.x].map(inside).sort((a, b) => a - b), [top, bottom] = [one.y, other.y].map(inside).sort((a, b) => a - b);
    return [{ name, x: (left + right) / 200, y: (top + bottom) / 200, width: (right - left) / 100, height: (bottom - top) / 100 }];
  });
};

/** Only what the family entered or confirmed, and what the file itself brought. Never the notes or the path on disk. */
export const downloadDetails = (photo: Photo, directory: PeopleDirectory, shown: 'original' | 'restored'): DownloadDetails => {
  const file = detailsOfShownScan(photo) ?? {}, parts = keywordParts(file.keywords), enhanced = shown === 'restored' && Boolean(photo.restoredUrl);
  const entered = (field: 'description' | 'location' | 'dateOfPhoto') => isAiMetadata(photo, field) ? '' : (photo[field] || '').trim();
  const written = (text = '') => isDeviceText(text) ? '' : text.trim();

  const description = entered('description'), title = firstSentence(description) || written(file.title);
  const dateOfPhoto = entered('dateOfPhoto'), date = isPartialDate(dateOfPhoto) && !dateOfPhoto.startsWith('--') ? dateOfPhoto : '', unsureDate = Boolean(date && photo.unconfirmed?.date);
  const place = withMark(entered('location'), photo.unconfirmed?.location);
  const confirmed = withoutSuggestedPeople(photo, directory.index), nameOf = (person: PhotoPerson) => withMark(withoutYears(person.name), isUnconfirmedPerson(photo, person));
  const people = [...new Set(directory.onPhoto(confirmed).map(nameOf))];

  const back = file.back?.trim() ?? '', original = originalComment(file), originalText = written(original?.text);
  const isKnown = (text: string) => {
    const held = [description || title, back], said = parseCommentDate(text);
    const sameDate = said && date.startsWith(said.date) && (said.unsure || parts.estimated) === unsureDate;
    return saysAlready(held, text) || Boolean(sameDate && saysAlready(held, said.rest));
  };
  const others = [back && `${BACK_LABEL} ${withoutLabels(back)}`, original && !isKnown(originalText) && `${original.label} ${withoutLabels(originalText)}`].filter(Boolean);
  const saidDate = date ? markUnconfirmed(formatPartialDate(date, 'sk'), unsureDate) : description || others.length ? NO_DATE : '';
  const comment = [withoutLabels(description), saidDate && `${DATE_LABEL} ${saidDate}`, ...others].filter(Boolean).join('\n');

  const series = photo.series?.name ?? (photo.notInSeries?.length ? undefined : parts.series), { printSize, originalScan } = file;
  const keywords = [
    place && `Miesto: ${place}`, ...people.map(name => `Osoba: ${name}`), series && `Séria: ${series}`, ...(photo.tags || []),
    printSize && `Formát: ${printSize.replace(/\s*×\s*/g, 'x')}${file.printSizeCalculated ? ' (podľa skenu)' : ''}`, originalScan && `pôvodný sken: ${originalScan}`,
    unsureDate && 'dátum odhadnutý', `Family Time Box foto: ${photo.id}`, ...parts.other,
  ].flatMap(keyword => keyword ? [keyword.replace(/;/g, ',').replace(/\s+/g, ' ').trim()] : []).filter(Boolean); // Windows separates keywords with ";"

  const { taken, author, subject, camera, gps } = file, imported = withoutEmpty({ title: file.title, comment: file.comment, keywords: file.keywords });
  const [cameraDay, cameraTime] = taken?.split('T') ?? [], day = date || cameraDay, time = day === cameraDay ? cameraTime : '00:00:00';
  return withoutEmpty<DownloadDetails>({
    title, comment, keywords: keywords.filter((keyword, at) => keywords.findIndex(other => other.toLowerCase() === keyword.toLowerCase()) === at), author, subject,
    taken: day?.length === 10 ? `${day.replace(/-/g, ':')} ${time}` : undefined, date, place, people, camera, gps,
    faces: facesOn(confirmed, nameOf, directory, enhanced), imported: Object.keys(imported).length ? imported : undefined, enhanced,
  });
};
