import { randomUUID } from 'node:crypto';
import type { FaceTag, FamilyTreeData, FamilyTreeSuggestion, FamilyTreeSuggestionDetails, FamilyTreeSuggestions, Photo } from '../../types';
import { EDITABLE, withDetail, type EditableDetail } from '../../utils/fileDetails';
import { FROM_FILE, MOST_LETTERS, shownScanId } from '../../utils/fileSource';
import { isPartialDate } from '../../utils/partialDates';
import { normalizePersonName, personLabel, personNameKey } from '../../utils/people';
import { idKey, isUnconfirmedPerson, nameKey, setUnconfirmedPerson } from '../../utils/personDirectory';
import { conflictingDetails, projectTree, suggestionBranch, treeSuggestionProblem, treeSuggestionsProblem, validateTreeSuggestions, withNeeds } from '../../utils/treeSuggestions';
import type { ArchivePhoto } from './archive';
import { fold, isSuggestedValue, personResolver, type SuggestableField } from './queries';

/**
 * Planning for suggestion writes. Each function looks at the current record and returns only the
 * fields to change, or throws a message for Claude. The rules mirror the app:
 * - A suggestion only fills an empty field or replaces another unconfirmed suggestion; it never
 *   touches anything the family entered or confirmed, nor what the photo's own file says.
 * - Suggested photo values are flagged exactly like the app's own AI suggestions, so the app shows
 *   them in violet with a Confirm button. Tree suggestions wait in their own queue.
 */

export const SUGGESTED_BY = 'Claude';
export const MAX_DESCRIPTION = 2000;
export const MAX_REASON = 500;
export const MAX_EVIDENCE = 20;
const MAX_PENDING_TREE_SUGGESTIONS = 200;

/** Firestore-style field paths to new values; `undefined` deletes the field. */
export type PhotoPatch = Record<string, unknown>;

const reasonText = (reason?: string) => {
  const value = reason?.trim();
  if (value && value.length > MAX_REASON) throw new Error(`Keep the reason under ${MAX_REASON} characters.`);
  return value || undefined;
};

/** Names of the marks in photo.unconfirmed. */
const MARK = { dateOfPhoto: 'date', location: 'location' } as const;
const FIELD_LABEL: Record<SuggestableField, string> = { dateOfPhoto: 'date', location: 'place', description: 'description' };

/** The marks say that Claude is not sure of its own suggestion. */
export interface PhotoDetailsInput { date?: string; dateUnconfirmed?: boolean; location?: string; locationUnconfirmed?: boolean; description?: string; reason?: string; basedOnPhotoIds?: string[] }

export const ALREADY_SUGGESTED = 'These values are already suggested on this photo.';

/** What the suggestion changes; nothing when all of it is suggested already, as when this very suggestion was saved but no answer came. */
export const suggestedDetails = (photo: ArchivePhoto, input: PhotoDetailsInput, knownPhotoIds: Set<string>): { patch: PhotoPatch; changed: string[] } => {
  const values: Partial<Record<SuggestableField, string>> = {};
  if (input.date !== undefined) {
    const date = input.date.trim();
    if (!isPartialDate(date) || date.startsWith('--')) throw new Error(`The date must be YYYY, YYYY-MM or YYYY-MM-DD (got "${input.date}").`);
    values.dateOfPhoto = date;
  }
  if (input.location !== undefined) {
    if (!input.location.trim()) throw new Error('The place is empty.');
    values.location = input.location.trim();
  }
  if (input.description !== undefined) {
    const description = input.description.trim();
    if (!description) throw new Error('The description is empty.');
    if (description.length > MAX_DESCRIPTION) throw new Error(`Keep the description under ${MAX_DESCRIPTION} characters.`);
    values.description = description;
  }
  const unsure: Partial<Record<SuggestableField, boolean>> = { dateOfPhoto: input.dateUnconfirmed, location: input.locationUnconfirmed };
  for (const field of ['dateOfPhoto', 'location'] as const) {
    if (unsure[field] !== undefined && values[field] === undefined) throw new Error(`${MARK[field]}Unconfirmed says how sure the ${MARK[field]} beside it is. Give the ${MARK[field]}, too, also when it is suggested already.`);
  }
  if (!Object.keys(values).length) throw new Error('Give at least one of date, location or description.');
  const sources = [...new Set(input.basedOnPhotoIds || [])];
  if (sources.length > MAX_EVIDENCE) throw new Error(`Give at most ${MAX_EVIDENCE} basedOnPhotoIds.`);
  const unknown = sources.filter(id => !knownPhotoIds.has(id) || id === photo.id);
  if (unknown.length) throw new Error(`basedOnPhotoIds must be other photos in the archive: ${unknown.join(', ')}.`);
  const reason = reasonText(input.reason);

  const patch: PhotoPatch = {};
  const changed: string[] = [];
  for (const [field, value] of Object.entries(values) as [SuggestableField, string][]) {
    const current = photo[field] || '';
    if (current && !isSuggestedValue(photo, field)) {
      throw new Error(`This photo already has a ${FIELD_LABEL[field]} the family entered ("${current.slice(0, 80)}"). Suggestions never replace it; mention your idea to the user instead.`);
    }
    const mark = field === 'description' ? undefined : MARK[field], marked = Boolean(mark && photo.unconfirmed?.[mark]);
    if (current === value) {
      // Suggested already: only how sure it is can change.
      if (unsure[field] === undefined || unsure[field] === marked) continue;
      if (photo.aiMetadata![field]!.suggestedBy !== SUGGESTED_BY) throw new Error(`This ${FIELD_LABEL[field]} was not suggested by Claude, so leave the mark to the family.`);
      patch[`unconfirmed.${mark}`] = unsure[field];
      changed.push(FIELD_LABEL[field]);
      continue;
    }
    if (current && photo.aiMetadata?.[field]?.suggestedBy === FROM_FILE) {
      throw new Error(`The photo's file itself suggests a ${FIELD_LABEL[field]} ("${current.slice(0, 80)}"). The family has to confirm or dismiss it in the app first; mention your idea to the user instead.`);
    }
    patch[field] = value;
    patch[`aiMetadata.${field}`] = { value, sourcePhotoIds: sources, suggestedBy: SUGGESTED_BY, ...(reason ? { reason } : {}) };
    // A mark that is there was for the value before.
    if (mark && marked !== Boolean(unsure[field])) patch[`unconfirmed.${mark}`] = Boolean(unsure[field]);
    changed.push(FIELD_LABEL[field]);
  }
  return { patch, changed };
};

export const planPhotoDetails: typeof suggestedDetails = (photo, input, knownPhotoIds) => {
  const plan = suggestedDetails(photo, input, knownPhotoIds);
  if (!plan.changed.length) throw new Error(ALREADY_SUGGESTED);
  return plan;
};

// ---------- direct edits ----------
// These save without a review step. Of the notes, only paragraphs that Claude wrote can be changed or removed. The mark
// of a guess can be set but not cleared, because only the family can say that something is certain.

/** What people can change about the file of the shown scan, by the app's own rule. '' removes a detail; an empty patch: it is all so already. A value that is there is only replaced or removed with `replace`. */
export const planFileDetails = (photo: ArchivePhoto, input: Partial<Record<EditableDetail, string>>, replace = false): PhotoPatch => {
  const others = Object.keys(input).filter(field => !EDITABLE.includes(field as EditableDetail));
  if (others.length) throw new Error(`Only ${EDITABLE.join(', ')} can be changed. The file's own texts stay as they are (${others.join(', ')}).`);
  const given = EDITABLE.filter(field => input[field] !== undefined), scanId = shownScanId(photo);
  if (!given.length) throw new Error(`Give at least one of ${EDITABLE.join(', ')}.`);
  const stored = photo.fileDetails?.[scanId], blocked: string[] = [];
  let after = photo as Photo;
  for (const field of given) {
    const value = input[field]!.trim();
    if (value.length > MOST_LETTERS) throw new Error(`Keep ${field} under ${MOST_LETTERS} characters.`);
    // A print size that was only calculated from the scan is nothing that anybody entered.
    const current = field === 'printSize' && stored?.printSizeCalculated ? '' : stored?.[field]?.trim();
    if (current && current !== value && !replace) blocked.push(`${field} ("${current}")`);
    after = withDetail(after, scanId, field, value);
  }
  if (blocked.length) throw new Error(`Nothing was saved: this would replace or remove what is already there: ${blocked.join('; ')}. If the user wants that, repeat with replace: true.`);
  const next = after.fileDetails![scanId]!;
  return Object.fromEntries([...EDITABLE, 'printSizeCalculated' as const].filter(field => stored?.[field] !== next[field]).map(field => [`fileDetails.${scanId}.${field}`, next[field]]));
};

/** Cleared it is false, as in the app, and not removed: without a value the check of new uploads may set the mark again. */
export const planNeedsRescan = (photo: ArchivePhoto, needsRescan: boolean): PhotoPatch | null => photo.needsRescan === needsRescan ? null : { needsRescan };

export const MAX_NOTE = 4000;

/** The day in Slovakia as the notes write it, "22. 12. 2026"; the hosted connector runs in UTC. */
export const slovakToday = (now = new Date()): string => {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Bratislava', day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(now);
  return ['day', 'month', 'year'].map(wanted => parts.find(({ type }) => type === wanted)!.value).join('. ');
};

const LINE_END = /\r\n|\r(?!\n)|\n/g, EMPTY_LINES = /(?:\r\n|\r(?!\n)|\n)(?:[^\S\r\n]*(?:\r\n|\r(?!\n)|\n))+/g;
const CLAUDE = /(?<![\p{L}\p{N}_])Claude(?![\p{L}\p{M}\p{N}_])/u, DAY = /(?<!\d)(?:0?[1-9]|[12]\d|3[01])\.\s*(?:0?[1-9]|1[0-2])\.\s*\d{4}(?!\d)/;
/** The day right after the name, which is when Claude wrote it; brackets can have other dates. */
const WRITTEN = new RegExp(`(${CLAUDE.source}[\\s,]*)${DAY.source}`, 'u');
/** Brackets of any kind that name Claude, dated or not; one pair can stand inside. */
const IN_BRACKETS = new RegExp(`[({\\[](?:[^(){}\\[\\]\\n]|\\([^()\\n]*\\))*${CLAUDE.source}`, 'u');
const sameLines = (text: string) => text.replace(LINE_END, '\n').trim();
/** Without empty lines: what comes after one is a paragraph of its own, has no heading, and would count as a person's. */
const oneParagraph = (text: string) => sameLines(text).replace(EMPTY_LINES, '\n');

/** The brackets in the first line that name Claude and a date. */
const claudesMark = (paragraph: string) => [...paragraph.split(LINE_END)[0].matchAll(/\([^()]*\)/g)].find(([text]) => CLAUDE.test(text) && DAY.test(text));
export const isClaudesParagraph = (paragraph: string): boolean => Boolean(claudesMark(paragraph.trim()));

/** Bold or other signs that are opened in the heading and closed after it: one of the two would stay behind. */
const opensSigns = (heading: string) => /(?:^|[\s(])(?:\*+|_+|~+|`+)(?=\S)/.test(heading.replace(/(\*+|_+|~+|`+)(?=\S)(.*?\S)\1/g, '$2'));

const headingOf = (today: string) => `Poznámka (Claude, ${today}):`;
/**
 * A paragraph as heading, with today's date, the space after it, and text. A heading is the mark at the very start; words
 * without punctuation, the mark and ":"; or a whole first line with the mark that ends in ":" and has no other punctuation.
 * Anything else may be a sentence, which must not stay under a new date, so then there is none; nor in "**Poznámka (…):**".
 */
const splitHeading = (paragraph: string, today: string): { heading: string; gap: string; text: string } | undefined => {
  const whole = paragraph.trim(), line = whole.split(LINE_END)[0].trimEnd(), [mark] = claudesMark(line) ?? [];
  if (!mark || !WRITTEN.test(mark)) return undefined;
  const start = line.indexOf(mark), before = line.slice(0, start), after = line.slice(start + mark.length), colon = /^\s*:/.exec(after)?.[0];
  const rest = colon ?? (start ? after : ''), others = before + rest.replace(/:$/, '');
  if (start && (!rest.endsWith(':') || /[.,:;!?]/.test(others) || IN_BRACKETS.test(others))) return undefined;
  if (opensSigns(before + mark + rest)) return undefined;
  const text = whole.slice(start + mark.length + rest.length);
  return { heading: before + mark.replace(WRITTEN, (_, name) => name + today) + rest, gap: /^\s*/.exec(text)![0], text: text.trimStart() };
};

/** New text of Claude's as one paragraph, without the one clear heading it may begin with. */
const claudesText = (text: string, today: string) => {
  const paragraph = oneParagraph(text);
  if (paragraph.length > MAX_NOTE) throw new Error(`Keep the note under ${MAX_NOTE} characters.`);
  const own = splitHeading(paragraph, today), body = own ? own.text : paragraph;
  if (!body) throw new Error('The text of the note is empty.');
  if (IN_BRACKETS.test(body)) throw new Error('Nothing was saved. The text has brackets that name Claude, which could be taken for a second heading. Give the text without a heading: it is written for you, with today\'s date. Name Claude in the text without brackets, and add notes that need headings of their own one by one.');
  return { heading: own?.heading, body };
};

export const planAddNotes = (photo: ArchivePhoto, text: string, today: string): { patch: PhotoPatch; notes: string } => {
  const { heading = headingOf(today), body } = claudesText(text, today), current = photo.notes || '';
  // Without its heading, which may be of another day or, in older notes, not there; and an accent can be stored in two ways.
  if (oneParagraph(current).normalize().includes(body.normalize())) throw new Error('These notes already contain that text.');
  const addition = `${heading}\n${body}`;
  const notes = current.trim() ? `${current.trimEnd()}\n\n${addition}` : addition;
  return { patch: { notes }, notes };
};

/** The paragraphs with their places in the notes. */
const paragraphsOf = (notes: string) => {
  const gaps = [...notes.matchAll(EMPTY_LINES)], starts = [0, ...gaps.map(gap => gap.index + gap[0].length)], ends = [...gaps.map(gap => gap.index), notes.length];
  return starts.map((start, at) => ({ start, end: ends[at], text: notes.slice(start, ends[at]) })).filter(({ text }) => text.trim());
};

/** Changes one paragraph that Claude wrote, or removes it (null). Everything else in the notes stays character for character. */
export const planEditNote = (photo: ArchivePhoto, { paragraph, replacement, today }: { paragraph: string; replacement: string | null; today: string }): { patch: PhotoPatch; notes: string } => {
  const current = photo.notes || '', wanted = sameLines(paragraph), all = paragraphsOf(current), found = all.filter(({ text }) => sameLines(text) === wanted);
  if (!wanted) throw new Error('The paragraph is empty.');
  if (paragraphsOf(wanted).length > 1) throw new Error('Give one paragraph only. An empty line ends a paragraph.');
  const next = replacement === null ? undefined : claudesText(replacement, today);
  if (!found.length) {
    if (next && all.some(({ text }) => sameLines(splitHeading(text, today)?.text ?? '') === next.body)) throw new Error('Nothing was changed: that paragraph is not in the notes, but the new text is already there, perhaps from an earlier call.');
    throw new Error('There is no such paragraph in the notes. Give the whole paragraph with its heading, exactly as get_photo has it now. If somebody edited it meanwhile, it is not only Claude\'s any more: ask the user.');
  }
  if (!isClaudesParagraph(wanted)) throw new Error('This paragraph does not count as Claude\'s, so only the family changes it, in the app. Claude\'s is one whose first line names Claude and a date in brackets, such as "Poznámka (Claude, 22. 12. 2026):". What stands after an empty line is a paragraph of its own, also below such a heading, because a person may have written it.');
  if (found.length > 1) throw new Error(`This paragraph is in the notes ${found.length} times, so it is not clear which one is meant. The family can change it in the app.`);

  const [{ start, end, text }] = found;
  if (next) {
    const old = splitHeading(text, today);
    if (old && sameLines(old.text) === next.body) throw new Error('The paragraph says that already.');
    const from = start + text.indexOf(text.trim());
    const notes = `${current.slice(0, from)}${old?.heading ?? headingOf(today)}${old?.gap || '\n'}${next.body}${current.slice(from + text.trim().length)}`;
    return { patch: { notes }, notes };
  }
  const at = all.indexOf(found[0]), before = all[at - 1], after = all[at + 1];
  // Of the two gaps around it the smaller one stays.
  const [gap] = before && after ? [current.slice(before.end, start), current.slice(end, after.start)].sort((a, b) => a.length - b.length) : [''];
  const notes = `${before ? current.slice(0, before.end) : ''}${gap}${after ? current.slice(after.start) : ''}`;
  return { patch: { notes }, notes };
};

export interface UnconfirmedInput { date?: boolean; location?: boolean; people?: string[] }

export const planMarkUnconfirmed = (photo: ArchivePhoto, tree: FamilyTreeData, input: UnconfirmedInput): { patch: PhotoPatch; marked: string[]; alreadyMarked: string[] } => {
  const patch: PhotoPatch = {};
  const marked: string[] = [], alreadyMarked: string[] = [];
  for (const [key, field] of [['date', 'dateOfPhoto'], ['location', 'location']] as const) {
    if (!input[key]) continue;
    if (!photo[field]?.trim()) throw new Error(`This photo has no ${FIELD_LABEL[field]} to mark.`);
    if (isSuggestedValue(photo, field)) throw new Error(`The ${FIELD_LABEL[field]} is still an AI suggestion waiting for the family. To say that it is unsure, send Claude's own suggestion again with ${key}Unconfirmed: true (suggest_photo_details).`);
    if (photo.unconfirmed?.[key]) { alreadyMarked.push(FIELD_LABEL[field]); continue; }
    patch[`unconfirmed.${key}`] = true;
    marked.push(FIELD_LABEL[field]);
  }
  if (input.people?.length) {
    const resolver = personResolver(tree);
    const present = resolver.peopleOn(photo);
    let marks: Pick<ArchivePhoto, 'unconfirmed'> = { unconfirmed: photo.unconfirmed };
    const before = marks;
    for (const reference of input.people) {
      // Look at who is on the photo first, so a namesake elsewhere in the tree is no obstacle.
      const exact = present.filter(person => personNameKey(person.name) === personNameKey(reference));
      const named = exact.length ? exact : present.filter(person => fold(person.name) === fold(reference.trim()));
      const treePerson = named.length === 1 ? undefined : resolver.find(reference);
      const person = named.length === 1 ? named[0] : present.find(item => item.key === (treePerson ? idKey(treePerson.id) : nameKey(reference)));
      if (!person) throw new Error(`"${reference}" is not a confirmed person on this photo. On it: ${present.map(item => item.name).join(', ') || 'nobody'}.`);
      const choice = { name: person.name, personId: person.personId };
      if (isUnconfirmedPerson(marks, choice)) { alreadyMarked.push(person.name); continue; }
      marks = setUnconfirmedPerson(marks, choice, true);
      marked.push(person.name);
    }
    if (marks !== before) patch['unconfirmed.people'] = marks.unconfirmed!.people;
  }
  if (!marked.length) throw new Error(alreadyMarked.length ? `Already marked as unconfirmed: ${alreadyMarked.join(', ')}.` : 'Give at least one of date: true, location: true or people.');
  return { patch, marked, alreadyMarked };
};

/** `unconfirmed`: Claude is not sure that it is this person. */
export interface FaceInput { person: string; faceId?: string; x?: number; y?: number; unconfirmed?: boolean }

const insideBox = (tag: Pick<FaceTag, 'x' | 'y'>, face: { x: number; y: number; width: number; height: number }) =>
  tag.x >= face.x && tag.x <= face.x + face.width && tag.y >= face.y && tag.y <= face.y + face.height;

export const planFaceName = (photo: ArchivePhoto, tree: FamilyTreeData, input: FaceInput): { patch: PhotoPatch; tag: FaceTag } => {
  if (photo.autoSuggestions?.file) throw new Error('The photo\'s file itself names somebody, and the app has not suggested that name yet. It does so when an editor opens the archive; look at the photo again after that.');
  const resolver = personResolver(tree);
  const treePerson = resolver.find(input.person);
  const name = treePerson?.name || normalizePersonName(input.person);
  if (!name) throw new Error('Give the person\'s name or family-tree id.');

  let point: { x: number; y: number };
  if (input.faceId) {
    const face = photo.detectedFaces?.find(candidate => candidate.id === input.faceId);
    if (!face) throw new Error(`No detected face "${input.faceId}" on this photo. Use a faceId from get_photo's facesWithoutTag, or x and y.`);
    point = { x: face.x + face.width / 2, y: face.y + face.height / 2 };
  } else if (input.x !== undefined && input.y !== undefined) {
    if (![input.x, input.y].every(value => Number.isFinite(value) && value >= 0 && value <= 100)) throw new Error('x and y are percentages from 0 to 100.');
    point = { x: input.x, y: input.y };
  } else throw new Error('Give a faceId (from get_photo) or the x and y of the face centre in percent.');

  const key = personNameKey(name);
  const existing = photo.faceTags.find(tag => treePerson ? resolver.faceOf(tag, photo).personId === treePerson.id : personNameKey(tag.name) === key);
  const face = photo.detectedFaces?.find(candidate => insideBox(point, candidate));
  const choice = { name, ...(treePerson ? { personId: treePerson.id } : {}) };
  const marks = (unconfirmed: boolean): PhotoPatch => isUnconfirmedPerson(photo, choice) === unconfirmed ? {} : { 'unconfirmed.people': setUnconfirmedPerson(photo, choice, unconfirmed).unconfirmed!.people };
  // A namesake may be there instead; this is about the person.
  const named = treePerson ? resolver.peopleOn(photo).some(person => person.key === idKey(treePerson.id)) : photo.people.some(person => personNameKey(person) === key) && !existing?.aiAddedPerson;
  // The same suggestion again: only how sure it is can change.
  if (existing?.aiSuggested && !named && existing.suggestedBy === SUGGESTED_BY && input.unconfirmed !== undefined
    && (face ? insideBox(existing, face) : Math.hypot(existing.x - point.x, existing.y - point.y) < 3)) {
    const patch = marks(input.unconfirmed);
    if (Object.keys(patch).length) return { patch, tag: existing };
  }
  if (existing) throw new Error(`${name} already has ${existing.aiSuggested ? 'a suggested' : 'a'} face tag on this photo.`);
  if (face && photo.faceTags.some(tag => insideBox(tag, face))) throw new Error('That face already has a tag.');
  if (!face && photo.faceTags.some(tag => Math.hypot(tag.x - point.x, tag.y - point.y) < 3)) throw new Error('Another tag is already at that spot.');

  const addedPerson = !photo.people.some(person => personNameKey(person) === key);
  if (input.unconfirmed && named) throw new Error(`${name} is already named on this photo, and a suggestion for the face does not make that unsure. Suggest the face without "unconfirmed" only if you are sure of it; otherwise tell the user.`);
  const tag: FaceTag = {
    id: randomUUID(), name, ...(treePerson ? { personId: treePerson.id } : {}),
    x: point.x, y: point.y, aiSuggested: true, ...(addedPerson ? { aiAddedPerson: true } : {}), suggestedBy: SUGGESTED_BY,
  };
  return { patch: { faceTags: [...photo.faceTags, tag], ...(addedPerson ? { people: [...photo.people, name] } : {}), ...(addedPerson || input.unconfirmed ? marks(Boolean(input.unconfirmed)) : {}) }, tag };
};

export type WithdrawField = 'date' | 'location' | 'description';
const WITHDRAW_FIELDS: Record<WithdrawField, SuggestableField> = { date: 'dateOfPhoto', location: 'location', description: 'description' };

/** Removes Claude's own pending suggestion from a photo. Confirmed values are never touched. */
export const planWithdrawFromPhoto = (photo: ArchivePhoto, input: { field?: WithdrawField; faceTagId?: string }, tree?: FamilyTreeData): PhotoPatch => {
  if (input.field) {
    const field = WITHDRAW_FIELDS[input.field];
    if (!isSuggestedValue(photo, field)) throw new Error(`There is no pending ${input.field} suggestion on this photo (it may have been confirmed or edited).`);
    if (photo.aiMetadata?.[field]?.suggestedBy !== SUGGESTED_BY) throw new Error(`That ${input.field} was suggested by the app, not by Claude; leave it to the family.`);
    // Leave no empty aiMetadata map behind when this was its only entry.
    const others = Object.keys(photo.aiMetadata || {}).filter(key => key !== field);
    const mark = field === 'description' ? undefined : MARK[field];
    return { [field]: '', ...(mark && photo.unconfirmed?.[mark] ? { [`unconfirmed.${mark}`]: false } : {}), ...(others.length ? { [`aiMetadata.${field}`]: undefined } : { aiMetadata: undefined }) };
  }
  if (input.faceTagId) {
    const tag = photo.faceTags.find(candidate => candidate.id === input.faceTagId);
    if (!tag || !tag.aiSuggested) throw new Error('There is no pending face suggestion with that id (it may have been confirmed or removed).');
    if (tag.suggestedBy !== SUGGESTED_BY) throw new Error('That face tag was suggested by the app, not by Claude; leave it to the family.');
    const faceTags = photo.faceTags.filter(candidate => candidate.id !== tag.id);
    const dropName = tag.aiAddedPerson && !faceTags.some(candidate => personNameKey(candidate.name) === personNameKey(tag.name));
    // Someone with the name of another person on the photo is there only through the tag, too.
    const resolver = tree && personResolver(tree), { key, personId } = resolver?.faceOf(tag, photo) ?? {};
    const gone = dropName || Boolean(personId && !resolver!.peopleOn({ ...photo, faceTags }).some(person => person.key === key));
    const marks = gone ? setUnconfirmedPerson(photo, tag, false) : photo;
    return { faceTags, ...(dropName ? { people: photo.people.filter(name => personNameKey(name) !== personNameKey(tag.name)) } : {}), ...(marks !== photo ? { 'unconfirmed.people': marks.unconfirmed!.people } : {}) };
  }
  throw new Error('Say what to withdraw: a field or a faceTagId.');
};

// ---------- family tree ----------

export interface TreeDetailsInput { birthDate?: string; deathDate?: string; places?: string[]; maidenName?: string; gender?: 'male' | 'female' }

const treeDetails = (input: TreeDetailsInput): FamilyTreeSuggestionDetails | undefined => {
  const details: FamilyTreeSuggestionDetails = {};
  for (const [field, label] of [['birthDate', 'birthDate'], ['deathDate', 'deathDate']] as const) {
    const value = input[field]?.trim();
    if (!value) continue;
    if (!isPartialDate(value) || value.startsWith('--')) throw new Error(`${label} must be YYYY, YYYY-MM or YYYY-MM-DD (got "${value}").`);
    details[field] = value;
  }
  const places = (input.places || []).map(place => place.trim()).filter(Boolean);
  if (places.length) details.locations = [...new Set(places)];
  if (input.maidenName?.trim()) details.maidenName = normalizePersonName(input.maidenName);
  if (input.gender) details.relationshipGender = input.gender;
  return Object.keys(details).length ? details : undefined;
};

const samePerson = (a?: string, b?: string) => !a || !b || a === b;
const sameRequest = (a: FamilyTreeSuggestion, b: FamilyTreeSuggestion) =>
  a.kind === b.kind && a.personId === b.personId && a.relation === b.relation && personNameKey(a.name || '') === personNameKey(b.name || '')
  && samePerson(a.relativeId || a.newPersonId, b.relativeId || b.newPersonId);

export interface TreeSuggestionInput extends TreeDetailsInput {
  kind: 'relative' | 'details';
  person: string;
  relation?: 'parent' | 'spouse' | 'child';
  name?: string;
  newPerson?: boolean; // Someone else than the person who already has this name.
  reason?: string;
  basedOnPhotoIds?: string[];
}

export const planTreeSuggestion = (tree: FamilyTreeData, current: FamilyTreeSuggestions, input: TreeSuggestionInput, knownPhotoIds: Set<string>, now = new Date()): { next: FamilyTreeSuggestions; suggestion: FamilyTreeSuggestion } => {
  // People who are themselves only suggested count too, so whole branches can be proposed at once.
  const pending = validateTreeSuggestions(current).suggestions;
  const projected = projectTree(tree, pending);
  const resolver = personResolver(projected);
  const anchor = resolver.find(input.person);
  if (!anchor) throw new Error(`No person "${input.person}" in the family tree. Use list_people to find them.`);
  const details = treeDetails(input);
  const sources = [...new Set(input.basedOnPhotoIds || [])];
  const unknown = sources.filter(id => !knownPhotoIds.has(id));
  if (unknown.length) throw new Error(`Unknown basedOnPhotoIds: ${unknown.join(', ')}.`);
  const reason = reasonText(input.reason);
  const base = { id: randomUUID(), personId: anchor.id, createdAt: now.toISOString(), suggestedBy: SUGGESTED_BY,
    ...(details ? { details } : {}), ...(reason ? { reason } : {}), ...(sources.length ? { sourcePhotoIds: sources } : {}) };

  let suggestion: FamilyTreeSuggestion;
  if (input.kind === 'relative') {
    if (input.newPerson && resolver.byId.has((input.name || '').trim())) throw new Error('newPerson needs the new person\'s full name, not the id of someone in the tree.');
    const known = input.newPerson ? undefined : resolver.find(input.name || '');
    const name = known?.name || normalizePersonName(input.name || '');
    if (!name) throw new Error('Give the relative\'s full name.');
    if (!input.relation) throw new Error('Give the relation: parent, spouse or child.');
    if (!known && /\([^)]*[\d?][^)]*\)/.test(name)) throw new Error('Give the name without years: the app adds "(YYYY - YYYY)" itself from birthDate and deathDate.');
    suggestion = { ...base, kind: 'relative', relation: input.relation, name, ...(known ? { relativeId: known.id } : { newPersonId: randomUUID() }) };
    const existing = known;
    if (existing && details) {
      const conflicts = conflictingDetails(projected, existing.id, details);
      if (conflicts.includes('birthDate') || conflicts.includes('maidenName')) throw new Error(`${personLabel(existing)} [id ${existing.id}] already has a different ${conflicts.join(', ')}. If you mean someone else with the same name, repeat with newPerson: true; if it is the same person, leave those details out, because suggestions never replace them.`);
      if (conflicts.length) throw new Error(`${existing.name} already has a different ${conflicts.join(', ')}; suggestions never replace it.`);
    }
  } else {
    if (!details) throw new Error('Give at least one detail: birthDate, deathDate, places, maidenName or gender.');
    const conflicts = conflictingDetails(projected, anchor.id, details);
    if (conflicts.length) throw new Error(`${anchor.name} already has a different ${conflicts.join(', ')}; suggestions never replace it.`);
    suggestion = { ...base, kind: 'details' };
  }

  if (pending.some(other => sameRequest(other, suggestion))) throw new Error('The same suggestion is already waiting for review.');
  const problem = treeSuggestionsProblem(tree, withNeeds([suggestion], pending)) || treeSuggestionProblem(projected, suggestion);
  if (problem === 'duplicateName') throw new Error('Someone with the same full name, maiden name and birth date is already in the tree or suggested, and that combination must be unique. If it is the same person, link them by id; if not, give a birthDate or maidenName that tells them apart.');
  if (problem) throw new Error(`This would not fit the family tree (${problem}), counting the suggestions already waiting. Check the people with get_person and list_tree_suggestions first.`);
  if (pending.length >= MAX_PENDING_TREE_SUGGESTIONS) throw new Error('Too many tree suggestions are waiting; ask the family to review them first.');
  return { next: { suggestions: [...pending, suggestion] }, suggestion };
};

/** Suggestions that build on the withdrawn one go with it. */
export const planWithdrawTreeSuggestion = (current: FamilyTreeSuggestions, id: string): FamilyTreeSuggestions => {
  const pending = validateTreeSuggestions(current).suggestions;
  const target = pending.find(suggestion => suggestion.id === id);
  if (!target) throw new Error('No pending tree suggestion with that id (it may have been confirmed or dismissed).');
  if (target.suggestedBy !== SUGGESTED_BY) throw new Error('That suggestion was not made by Claude; leave it to the family.');
  const branch = new Set(suggestionBranch(target, pending));
  if ([...branch].some(suggestion => suggestion.suggestedBy !== SUGGESTED_BY)) throw new Error('A suggestion that was not made by Claude builds on this one; leave it to the family.');
  return { suggestions: pending.filter(suggestion => !branch.has(suggestion)) };
};
