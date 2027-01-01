import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { CachedArchive, imageReference, PhotoGone, type ArchivePhoto, type FieldPatch, type ImageVariant, type SuggestionWriter } from './archive';
import { documentDetail, documentTitle, MAX_DOCUMENT_NAME, MAX_DOCUMENT_TEXT, newDocument, pageImage, planDocumentUpdate, searchDocuments } from './documents';
import { prepareDocumentPages, readableCopy, storeDocumentPages } from './documentPages';
import { AuthError } from './firestoreSource';
import { photoIds, type PhotoIds } from './photoIds';
import { MAX_PHOTOS, SAVING_TIME, saveEach, type OpenArchive } from './photoSaver';
import { newPhotoRecord, prepareUploadFile } from './upload';
import { archiveOverview, familyTreeView, listPeople, personDetail, photoDetail, searchPhotos } from './queries';
import { createSeries, dissolveSeries, listSeries, MAX_SERIES_NAME, updateSeries } from './series';
import { ALREADY_SUGGESTED, MAX_DESCRIPTION, MAX_EVIDENCE, MAX_NOTE, MAX_REASON, planAddNotes, planEditNote, planFaceName, planFileDetails, planMarkUnconfirmed, planNeedsRescan, planPhotoDetails, planTreeSuggestion, planWithdrawFromPhoto, planWithdrawTreeSuggestion, slovakToday, suggestedDetails, type PhotoPatch } from './suggestions';
import { EDITABLE } from '../../utils/fileDetails';
import { MOST_LETTERS, shownScanId } from '../../utils/fileSource';
import { describeTreeSuggestion, projectTree, suggestionNeeds, treeSuggestionsProblem, withNeeds } from '../../utils/treeSuggestions';

/**
 * The connector's tools, shared by the local stdio server (mcp/src/server.ts) and the hosted
 * endpoint (functions/src/mcp). Options decide what only makes sense locally.
 */
export interface ToolOptions {
  /** upload_photos, create_document and add_document_pages read files from this computer's disk, so only the local server offers them. */
  localFileUploads?: boolean;
  /** The clock, for tests. */
  now?: () => number;
}

const VERSION = '2.7.0';

/** Same id format as the app's uploads (App.tsx generateId). */
export const generatePhotoId = () => Math.random().toString(36).substr(2, 9);
/** Images above this size are not sent; Claude's image input limit is about 5 MB after base64. */
export const MAX_IMAGE_BYTES = 3_750_000;

/**
 * What Claude is told about the whole archive. Some clients cut this off after about 2,000 characters, so it stays below
 * that, the most important first; what concerns one tool is in the description of that tool.
 */
export const instructions = (localFiles: boolean) => `Family Time Box is a private photo archive of a Slovak family; texts are mostly in Slovak. Reading is free. Changes are of two kinds:
- Dates, places, descriptions, names on photos and the family tree are only ever suggestions (suggest_*): the family confirms or dismisses them in the app. They never replace what the family entered. Look first (get_photo, view_photo, get_person), suggest only what the evidence supports, give a short reason, and not in bulk unless asked. withdraw_suggestion takes back your own.
- These save at once, without review: add_photo_notes, edit_photo_note, mark_photo_unconfirmed, update_file_details, set_needs_rescan, create_series, update_series, dissolve_series, update_document${localFiles ? `, upload_photos, create_document, add_document_pages` : ''}. Use them only when the user asked for that change, and say what was saved and what was not.
- Pass move: true or replace: true only when the user wants what is there changed.
- Never state as fact what is under "suggested" or "unconfirmed" (nobody checked it) or in "familyUnsureAbout".
- File data (path, original scan, print size, text on the back) belongs in update_file_details, not in notes. Conclusions and reasons go into notes.
- People may share a name; full name, maiden name and birth date together are unique. Compare them, and use ids.
- Write people as in "label": "Ján Vzor (1930 - 1999)"; "?" is an unknown year, "(1960)" someone confirmed as living. A missing date of death does not mean that someone lives.
- Dates are YYYY, YYYY-MM or YYYY-MM-DD; "unknown" means undated.
- Documents (letters, IDs, certificates…) are apart from photos and have their own tools.
${localFiles ? `- Upload only files the user asked for, after looking for duplicates. upload_photos keeps their file details and makes suggestions from them itself; rescanOf marks a better scan of a photo.
` : ''}- Changes show in the app after a reload.`;

type ImageContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** Adds one image with its label, or the next best version and the reason. */
const addImage = async (content: ImageContent[], source: CachedArchive, label: string, version: ImageVariant, referenceOf: (variant: ImageVariant) => string | undefined, shrinkLarge?: typeof readableCopy) => {
  const notes: string[] = [];
  for (const variant of version === 'thumbnail' ? ['thumbnail', 'original'] as const : [version, 'thumbnail'] as const) {
    const reference = referenceOf(variant);
    if (!reference) { notes.push(`no ${variant} version`); continue; }
    try {
      let image = await source.loadImage(reference);
      const smaller = image.data.length > MAX_IMAGE_BYTES ? shrinkLarge?.(image) : undefined;
      if (smaller) { image = smaller; notes.push('made smaller to send'); }
      if (image.data.length > MAX_IMAGE_BYTES) { notes.push(`${variant} is too large to send (${(image.data.length / 1e6).toFixed(1)} MB)`); continue; }
      content.push({ type: 'text', text: `${label}: ${variant}${notes.length ? ` (${notes.join('; ')})` : ''}` });
      content.push({ type: 'image', data: image.data.toString('base64'), mimeType: image.mimeType });
      return;
    } catch (error) { notes.push(`${variant} could not be loaded: ${(error as Error).message}`); }
  }
  content.push({ type: 'text', text: `${label}: no image (${notes.join('; ')}).` });
};

export const createServer = (archive: () => Promise<CachedArchive>, options: ToolOptions = { localFileUploads: true }) => {
  const server = new McpServer({ name: 'family-time-box', version: VERSION }, { instructions: instructions(Boolean(options.localFileUploads)) });
  const clock = options.now ?? Date.now;
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const suggests = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
  const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
  const failure = (error: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: (error as Error)?.message || String(error) }] });
  const load = async () => {
    const source = await archive();
    const [photos, tree] = await Promise.all([source.loadPhotos(), source.loadFamilyTree()]);
    return { source, photos, tree };
  };

  server.registerTool('archive_overview', {
    title: 'Archive overview',
    description: 'Counts and coverage of the family archive: number of documents, photos per decade, undated photos, photos without people or with unnamed faces, pending AI suggestions, most frequent people, places and tags, family tree size. A good first call.',
    inputSchema: {},
    annotations: readOnly,
  }, async () => {
    try {
      const { source, photos, tree } = await load();
      const documents = await source.loadDocuments();
      const { source: description, ...overview } = archiveOverview(photos, tree, source.source.description);
      return json({ source: description, documents: documents.length, ...overview });
    } catch (error) { return failure(error); }
  });

  server.registerTool('search_photos', {
    title: 'Search photos',
    description: 'Find photos by words in the description, notes, place, file name, tags, people or what the file says, such as its title, comment and keywords (accents and case are ignored), by person, tag, series, place or date range, or find gaps (undated, no people, unnamed faces) and photos to be scanned again. Returns short summaries; use get_photo for details and view_photo to look at them.',
    inputSchema: {
      text: z.string().optional().describe('Words that must all appear, e.g. "škôlka Senica".'),
      person: z.string().optional().describe('Person name or family-tree id. Only confirmed tags count.'),
      tag: z.string().optional().describe('Exact tag.'),
      location: z.string().optional().describe('Part of the place name.'),
      dateFrom: z.string().optional().describe('YYYY, YYYY-MM or YYYY-MM-DD. Excludes undated photos.'),
      dateTo: z.string().optional().describe('YYYY, YYYY-MM or YYYY-MM-DD, inclusive. Excludes undated photos.'),
      undated: z.boolean().optional().describe('true: only undated photos; false: only dated ones.'),
      withoutPeople: z.boolean().optional().describe('true: photos with no confirmed person.'),
      withUnnamedFaces: z.boolean().optional().describe('true: photos where the face detector found more faces than are named.'),
      withPendingSuggestions: z.boolean().optional().describe('true: photos with unconfirmed AI suggestions.'),
      series: z.string().optional().describe('Photo series: its id or whole name.'),
      needsRescan: z.boolean().optional().describe('true: only photos marked as needing a better scan; false: only the others.'),
      sort: z.enum(['date', 'date_desc', 'uploaded']).optional().describe('date (oldest first, default), date_desc, or uploaded (newest upload first). Undated photos come last.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 25.'),
      offset: z.number().int().min(0).optional(),
    },
    annotations: readOnly,
  }, async search => {
    try {
      const { photos, tree } = await load();
      return json(searchPhotos(photos, tree, search));
    } catch (error) { return failure(error); }
  });

  server.registerTool('list_series', {
    title: 'List photo series',
    description: 'Photo series of the archive (photos of one event), by name: id, name, dates, number of photos and cover photo. For the photos of one use search_photos with series.',
    inputSchema: { text: z.string().optional().describe('Words that must all appear in the name (accents and case are ignored).') },
    annotations: readOnly,
  }, async ({ text }) => {
    try {
      const source = await archive();
      return json(listSeries(await source.loadPhotos(), text));
    } catch (error) { return failure(error); }
  });

  server.registerTool('get_photo', {
    title: 'Get photo details',
    description: 'All metadata of one photo: date, place, description, confirmed people and face tags with family-tree ids, detected vs named faces, tags, series, whether it needs a better scan, file details (what the file of the shown scan says), other scans of the same print, better scans of it that wait under Duplicates in the app ("betterScansWaiting") or the photo this one is a better scan of ("rescanOf"), unconfirmed AI suggestions ("unsure": whoever suggested it was not sure either), and which image versions exist. "people" are confirmed tags; a person can be tagged without a card in the family tree. "notes" are the family\'s internal notes, "familyUnsureAbout" is what the family itself marked as a guess. "fileDetails" are the file\'s own words, which nobody has checked against the photo, and what is known about the print ("back": text on the back); "byClaude" there means that Claude wrote title and comment, not the family. Here as in every other tool, the id of a photo that was joined into another one stands for that one, and "joined" says so.',
    inputSchema: { photoId: z.string().describe('Photo id from search_photos.') },
    annotations: readOnly,
  }, async ({ photoId }) => {
    try {
      const { photos, tree } = await load();
      const ids = photoIds(photos), id = ids.one(photoId), photo = photos.find(candidate => candidate.id === id);
      if (!photo) throw new Error(`No photo with id "${photoId}".`);
      return json(ids.inAnswer(photoDetail(photo, tree, photos)));
    } catch (error) { return failure(error); }
  });

  server.registerTool('view_photo', {
    title: 'View photos',
    description: 'Returns the images so you can look at them: thumbnails by default (small, up to 8 at once), or the restored or original scan (up to 2 at once, large). Falls back to the thumbnail when a version is missing or too large. Prefer thumbnails; ask for "original" only when detail matters.',
    inputSchema: {
      photoIds: z.array(z.string()).min(1).max(8).describe('Photo ids from search_photos.'),
      version: z.enum(['thumbnail', 'restored', 'original']).optional().describe('Default thumbnail.'),
    },
    annotations: readOnly,
  }, async ({ photoIds: given, version = 'thumbnail' }) => {
    try {
      const { source, photos } = await load();
      const ids = photoIds(photos), wanted = ids.list(given);
      if (version !== 'thumbnail' && wanted.length > 2) throw new Error('Ask for at most 2 photos at a time in restored or original size, or use thumbnails.');
      const content: ImageContent[] = ids.lines().map(text => ({ type: 'text', text }));
      for (const id of wanted) {
        const photo = photos.find(candidate => candidate.id === id);
        if (!photo) { content.push({ type: 'text', text: `${id}: no such photo.` }); continue; }
        const label = `${id} (${photo.dateOfPhoto || 'undated'}${photo.location ? `, ${photo.location}` : ''})`;
        await addImage(content, source, label, version, variant => imageReference(photo, variant));
      }
      return { content };
    } catch (error) { return failure(error); }
  });

  const loadDocument = async (documentId: string) => {
    const source = await archive();
    const document = (await source.loadDocuments()).find(candidate => candidate.id === documentId);
    if (!document) throw new Error(`No document with id "${documentId}".`);
    return { source, document };
  };

  server.registerTool('search_documents', {
    title: 'Search documents',
    description: 'Find documents (letters, postcards, IDs, certificates, magazines…) by words in the name, description, notes, place, people or file names (accents and case are ignored), by author or recipient, place or date range. Without filters it lists all. Returns summaries; use get_document for details and view_document to look at the pages.',
    inputSchema: {
      text: z.string().optional().describe('Words that must all appear.'),
      person: z.string().optional().describe('Author or recipient: name or family-tree id.'),
      role: z.enum(['author', 'recipient']).optional().describe('With person: only as author or only as recipient.'),
      location: z.string().optional().describe('Part of the place name.'),
      dateFrom: z.string().optional().describe('YYYY, YYYY-MM or YYYY-MM-DD. Excludes undated documents.'),
      dateTo: z.string().optional().describe('YYYY, YYYY-MM or YYYY-MM-DD, inclusive. Excludes undated documents.'),
      undated: z.boolean().optional().describe('true: only undated documents; false: only dated ones.'),
      unnamed: z.boolean().optional().describe('true: only documents without a name; false: only named ones.'),
      sort: z.enum(['date', 'date_desc', 'uploaded']).optional().describe('date (oldest first, default), date_desc, or uploaded (newest first). Undated documents come last.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 25.'),
      offset: z.number().int().min(0).optional(),
    },
    annotations: readOnly,
  }, async search => {
    try {
      const source = await archive();
      const [documents, tree] = await Promise.all([source.loadDocuments(), source.loadFamilyTree()]);
      return json(searchDocuments(documents, tree, search));
    } catch (error) { return failure(error); }
  });

  server.registerTool('get_document', {
    title: 'Get document details',
    description: 'All details of one document: name, date, place, authors and recipients with family-tree ids, description, internal notes, what the family is unsure about, and its pages in order.',
    inputSchema: { documentId: z.string().describe('Document id from search_documents.') },
    annotations: readOnly,
  }, async ({ documentId }) => {
    try {
      const { source, document } = await loadDocument(documentId);
      return json(documentDetail(document, await source.loadFamilyTree()));
    } catch (error) { return failure(error); }
  });

  server.registerTool('view_document', {
    title: 'View document pages',
    description: 'Returns pages of a document as images: thumbnails by default (up to 8 at once), or the original or AI-restored scan (up to 2 at once, large). Use "original" to read the writing; a restoration may have changed it.',
    inputSchema: {
      documentId: z.string(),
      pages: z.array(z.number().int().min(1)).min(1).max(8).optional().describe('Page numbers, from 1. Default: the first ones.'),
      version: z.enum(['thumbnail', 'restored', 'original']).optional().describe('Default thumbnail.'),
    },
    annotations: readOnly,
  }, async ({ documentId, pages, version = 'thumbnail' }) => {
    try {
      const most = version === 'thumbnail' ? 8 : 2;
      if (pages && pages.length > most) throw new Error(`Ask for at most ${most} pages at a time in ${version} size.`);
      const { source, document } = await loadDocument(documentId);
      const total = document.pages.length;
      const content: ImageContent[] = [];
      for (const number of pages || document.pages.slice(0, most).map((_, position) => position + 1)) {
        const page = document.pages[number - 1];
        if (!page) { content.push({ type: 'text', text: `Page ${number}: no such page (the document has ${total}).` }); continue; }
        await addImage(content, source, `${documentTitle(document)}, page ${number} of ${total}`, version, variant => pageImage(page, variant),
          // Decoding a large scan needs more memory than the hosted endpoint has.
          options.localFileUploads ? readableCopy : undefined);
      }
      return { content };
    } catch (error) { return failure(error); }
  });

  server.registerTool('list_people', {
    title: 'List people',
    description: 'Everyone in the family tree with birth and death dates, relationship to the person who is signed in and number of photos, plus names tagged on photos that have no family-tree card. Relationship titles ("Grandfather", "Cousin"…) are seen from the person who is signed in ("seenFrom"); how two others are related is in get_person with relativeTo. A "label" without years: the name has no card, or several people share it and nobody chose which one. Never type years into a name.',
    inputSchema: { query: z.string().optional().describe('Part of a name, maiden name included.') },
    annotations: readOnly,
  }, async ({ query }) => {
    try {
      const { photos, tree } = await load();
      return json(listPeople(photos, tree, { query }));
    } catch (error) { return failure(error); }
  });

  server.registerTool('get_person', {
    title: 'Get person',
    description: 'One family member: names (maiden name included), dates, places, parents, partners, siblings, children, relationship to the person who is signed in or to another person, and their photos, earliest first.',
    inputSchema: {
      person: z.string().describe('Name or family-tree id.'),
      relativeTo: z.string().optional().describe('Another person (name or id): also returns how "person" is related to them, e.g. "Grandfather".'),
      photoLimit: z.number().int().min(0).max(100).optional().describe('How many photo summaries to include (default 20).'),
    },
    annotations: readOnly,
  }, async ({ person, relativeTo, photoLimit }) => {
    try {
      const { photos, tree } = await load();
      return json(personDetail(photos, tree, person, { relativeTo, photoLimit }));
    } catch (error) { return failure(error); }
  });

  server.registerTool('get_family_tree', {
    title: 'Get family tree',
    description: 'The family tree as people and families (parents → children). Give "focus" to get only the people within a few steps of one person.',
    inputSchema: {
      focus: z.string().optional().describe('Name or id of the person to centre on.'),
      steps: z.number().int().min(1).max(10).optional().describe('With focus: how many parent/child/partner links to follow (default 2).'),
    },
    annotations: readOnly,
  }, async ({ focus, steps }) => {
    try {
      const { photos, tree } = await load();
      return json(familyTreeView(photos, tree, { focus, steps }));
    } catch (error) { return failure(error); }
  });

  const writerFor = async () => {
    const source = await archive();
    const writer = source.source.writer;
    if (!writer) throw new Error(source.source.refusal ?? 'Changes can only be saved to the hosted archive. This server is reading an archive folder (--folder / FTB_ARCHIVE_FOLDER).');
    source.invalidate(); // Plan against fresh data.
    return { source, writer };
  };
  /**
   * Changes one photo, and gives what was written and which photo it was. Only for an id that is not there is the whole
   * archive read: its photo may have been joined into another one.
   */
  const changePhoto = async ({ source, writer }: { source: CachedArchive; writer: SuggestionWriter }, photoId: string, plan: (photo: ArchivePhoto) => FieldPatch | null) => {
    try { return { patch: (await writer.updatePhoto(photoId, plan)).patch, photo: { photoId } }; }
    catch (error) {
      if (!(error instanceof PhotoGone)) throw error;
      const ids = photoIds(await source.loadPhotos()), id = ids.one(photoId);
      if (id === photoId) throw error;
      try { return { patch: (await writer.updatePhoto(id, plan)).patch, photo: ids.inAnswer({ photoId: id }) }; } catch (refusal) { throw ids.inError(refusal); }
    } finally { source.invalidate(); }
  };
  /** For changes of several photos: they are read fresh, also for the tools called next. */
  const savingPhotos = async (change: (archive: OpenArchive, ids: PhotoIds) => Promise<object>) => {
    const start = clock(); // Reading the archive counts, too.
    try {
      const { source, writer } = await writerFor();
      const reread = () => { source.invalidate(); return source.loadPhotos(); };
      try {
        const photos = await source.loadPhotos(), ids = photoIds(photos);
        try { return json(ids.inAnswer(await change({ photos, writer, reread, timeUp: () => clock() - start >= SAVING_TIME }, ids))); } catch (error) { throw ids.inError(error); }
      } finally { source.invalidate(); }
    } catch (error) { return failure(error); }
  };
  const onlyWhenAsked = 'Saves at once (no review), so only when the user asked for this change; then say what was saved.';
  const lineForEach = '"results" has a line for every photo: whether it is done, and if not, why. "saved" says whether this call changed anything, or "unknown" when the connection was lost; "note" says how to finish what is not done, also when a call took too long and ended early.';
  const photoIdList = z.array(z.string()).max(MAX_PHOTOS);
  const pendingNote = 'It now waits for the family to confirm or dismiss it in the app (reload the app to see it).';
  const detailsShape = {
    birthDate: z.string().optional().describe('YYYY, YYYY-MM or YYYY-MM-DD.'),
    deathDate: z.string().optional().describe('YYYY, YYYY-MM or YYYY-MM-DD.'),
    places: z.array(z.string()).optional().describe('Places associated with the person (added to existing ones).'),
    maidenName: z.string().optional(),
    gender: z.enum(['male', 'female']).optional().describe('Only used for relationship titles.'),
  };
  const evidenceShape = {
    reason: z.string().max(500).optional().describe('Short evidence the family will see, e.g. "Same house and clothes as img304 (July 1968)".'),
    basedOnPhotoIds: z.array(z.string()).max(20).optional().describe('Other archive photos that are the evidence.'),
  };

  server.registerTool('suggest_photo_details', {
    title: 'Suggest photo date, place or description',
    description: `Proposes a date, place and/or description (caption) for a photo, or for up to ${MAX_PHOTOS} different photos at once with "photos". Only fills fields that are empty or hold another unconfirmed suggestion; never replaces what the family entered. Mark an estimate with dateUnconfirmed or locationUnconfirmed: the family can then confirm it as unsure or as certain. Descriptions should follow the archive's language (usually Slovak) and use people's caption names (nameUsedInCaptions from get_person). File data (path, original scan, print size, text on the back) belongs in update_file_details, not here. With "photos", ${lineForEach}`,
    inputSchema: {
      photoId: z.string().optional().describe('One photo, with the values beside it.'),
      date: z.string().optional().describe('YYYY, YYYY-MM or YYYY-MM-DD; as precise as the evidence allows.'),
      dateUnconfirmed: z.boolean().optional().describe('true: the date is an estimate ("about 1975"). Send the same date again to add the mark to your own waiting suggestion, or with false to take it off.'),
      location: z.string().optional(),
      locationUnconfirmed: z.boolean().optional().describe('The same for the place.'),
      description: z.string().max(MAX_DESCRIPTION).optional(),
      ...evidenceShape,
      // Limits are checked for each photo, so that one that is too long does not stop the others.
      photos: z.array(z.object({
        photoId: z.string(), date: z.string().optional(), dateUnconfirmed: z.boolean().optional(), location: z.string().optional(), locationUnconfirmed: z.boolean().optional(), description: z.string().optional().describe(`At most ${MAX_DESCRIPTION} characters.`),
        reason: z.string().optional().describe(`At most ${MAX_REASON} characters.`), basedOnPhotoIds: z.array(z.string()).optional().describe(`At most ${MAX_EVIDENCE}.`),
      })).min(1).max(MAX_PHOTOS).optional().describe('Instead of photoId and all values beside it: several photos, each once with its own values.'),
    },
    annotations: suggests,
  }, async ({ photos, photoId, date, dateUnconfirmed, location, locationUnconfirmed, description, reason, basedOnPhotoIds }) => {
    try {
      const beside = [photoId, date, dateUnconfirmed, location, locationUnconfirmed, description, reason, basedOnPhotoIds].some(value => value !== undefined);
      if (photos ? beside : photoId === undefined) throw new Error('Nothing was saved. Give either photoId with its values, or photos with the values of each, not both.');
      if (photos) {
        return await savingPhotos(async (archive, ids) => {
          const current = photos.map(item => ({ ...item, photoId: ids.one(item.photoId), ...(item.basedOnPhotoIds ? { basedOnPhotoIds: ids.list(item.basedOnPhotoIds) } : {}) }));
          const items = [...new Map(current.map(item => [JSON.stringify(item), item])).values()];
          const twice = [...new Set(items.map(item => item.photoId).filter((id, at, all) => all.indexOf(id) !== at))];
          if (twice.length) throw new Error(`Nothing was saved. More than once in this call: ${twice.join(', ')}. Give each photo once, with all its values.`);
          const known = new Set(archive.photos.map(photo => photo.id)), suggested = new Map<string, string[]>();
          const answer = await saveEach(archive, new Map(items.map(({ photoId: id, ...input }) => [id, photo => {
            const { patch, changed } = suggestedDetails(photo, input, known);
            if (!changed.length) return null;
            suggested.set(id, changed);
            return patch;
          }])), 'The suggestions now wait for the family to confirm or dismiss them in the app (reload the app to see them).');
          return { ...answer, results: answer.results.map(line => !line.done ? line : suggested.has(line.photoId) ? { ...line, suggested: suggested.get(line.photoId) } : { ...line, reason: ALREADY_SUGGESTED }) };
        });
      }
      const open = await writerFor(), all = await open.source.loadPhotos(), known = new Set(all.map(photo => photo.id)), ids = photoIds(all);
      const id = ids.one(photoId!), sources = basedOnPhotoIds && ids.list(basedOnPhotoIds);
      let changed: string[] = [];
      const { photo } = await changePhoto(open, id, stored => {
        const plan = planPhotoDetails(stored, { date, dateUnconfirmed, location, locationUnconfirmed, description, reason, basedOnPhotoIds: sources }, known);
        changed = plan.changed;
        return plan.patch;
      }).catch(error => { throw ids.inError(error); });
      return json(ids.inAnswer({ saved: true, ...photo, suggested: changed, note: pendingNote }));
    } catch (error) { return failure(error); }
  });

  // Additive, so not destructive; a repeated call changes nothing more (it is refused).
  const edits = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

  server.registerTool('add_photo_notes', {
    title: 'Add to a photo\'s internal notes',
    description: 'Adds a paragraph to the end of a photo\'s internal notes and saves it at once (no review), so only when the user asked for it; then say what was saved. Existing notes are kept. It gets the heading "Poznámka (Claude, <today>):", or the one the text begins with, if that is one such as "Kontext (doplnil Claude, 22. 12. 2026):", with today\'s date in it. Other brackets that name Claude are refused. It stays one paragraph: an empty line in it becomes a line break. File data (path, original scan, print size, text on the back) belongs in update_file_details, not in notes. To change such a paragraph later use edit_photo_note. Notes are for the family only: shown in the photo editor, not in the viewer or slideshow, found by search, and used as background when AI writes a description. Use the archive\'s language (usually Slovak). For a caption use suggest_photo_details instead.',
    inputSchema: { photoId: z.string(), text: z.string().max(MAX_NOTE).describe('The text to add.') },
    annotations: edits,
  }, async ({ photoId, text }) => {
    try {
      let notes = '';
      const { photo } = await changePhoto(await writerFor(), photoId, stored => {
        const plan = planAddNotes(stored, text, slovakToday());
        notes = plan.notes;
        return plan.patch;
      });
      return json({ saved: true, ...photo, notes });
    } catch (error) { return failure(error); }
  });

  server.registerTool('mark_photo_unconfirmed', {
    title: 'Mark photo details as unconfirmed',
    description: `Marks a photo's date, place and/or people as something the family is not sure about. ${onlyWhenAsked} The value itself stays. The app shows the mark next to it and AI descriptions treat it as uncertain. It cannot clear a mark: only the family confirms, in the app. Existing marks are in familyUnsureAbout from get_photo.`,
    inputSchema: {
      photoId: z.string(),
      date: z.literal(true).optional().describe('true: mark the date.'),
      location: z.literal(true).optional().describe('true: mark the place.'),
      people: z.array(z.string()).max(50).optional().describe('Names or family-tree ids of confirmed people on this photo to mark.'),
    },
    annotations: edits,
  }, async ({ photoId, date, location, people }) => {
    try {
      const open = await writerFor(), tree = await open.source.loadFamilyTree();
      let marked: string[] = [], alreadyMarked: string[] = [];
      const { photo } = await changePhoto(open, photoId, stored => {
        const plan = planMarkUnconfirmed(stored, tree, { date, location, people });
        ({ marked, alreadyMarked } = plan);
        return plan.patch;
      });
      return json({ saved: true, ...photo, marked, ...(alreadyMarked.length ? { alreadyMarked } : {}) });
    } catch (error) { return failure(error); }
  });

  server.registerTool('edit_photo_note', {
    title: 'Edit Claude\'s own note on a photo',
    description: `Replaces or removes one paragraph of a photo's internal notes that Claude wrote. ${onlyWhenAsked} Claude's is only a paragraph whose first line names Claude and a date in brackets, e.g. "Poznámka (Claude, 22. 12. 2026):"; all others are refused, also a part of Claude's text that stands after an empty line. The other paragraphs stay as they are. A replacement keeps the heading and gets today's date in it; if the first line is no clear heading but part of the text, it is replaced too and the usual heading is written. Returns the notes as they are now.`,
    inputSchema: {
      photoId: z.string(),
      paragraph: z.string().describe('The whole paragraph with its heading, exactly as in "notes" of get_photo. Paragraphs are separated by empty lines.'),
      replacement: z.string().max(MAX_NOTE).nullish().describe('The new text, without a heading and without brackets that name Claude. It stays one paragraph: an empty line in it becomes a line break.'),
      remove: z.boolean().optional().describe('true, without replacement: removes the paragraph.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ photoId, paragraph, replacement, remove = false }) => {
    try {
      // Removing has to be said, so that a forgotten replacement removes nothing.
      if (remove === (typeof replacement === 'string')) throw new Error('Nothing was changed. Give either the replacement, or remove: true to remove the paragraph.');
      let notes = '';
      const { photo } = await changePhoto(await writerFor(), photoId, stored => {
        const plan = planEditNote(stored, { paragraph, replacement: replacement ?? null, today: slovakToday() });
        notes = plan.notes;
        return plan.patch;
      });
      return json({ saved: true, ...photo, notes });
    } catch (error) { return failure(error); }
  });

  const detail = z.string().max(MOST_LETTERS).optional();
  server.registerTool('update_file_details', {
    title: 'Edit the file details of a photo',
    description: `Sets what is known about the file and the print of the scan that is shown: path, original scan, print size and text on the back. ${onlyWhenAsked} File data belongs here, not in notes. Only the given details change. One that already has a different value is replaced, or removed with an empty text, only with replace: true; otherwise the whole call is refused, nothing is saved, and the answer names the present value. A print size that the app only calculated counts as empty. The file's own texts (title, comment, keywords…) cannot be changed. "before" and "now" have the given details as they were and as they are.`,
    // Strict, so that a text of the file is refused and not silently left out.
    inputSchema: z.strictObject({
      photoId: z.string(),
      path: detail.describe('Where the file is on the family\'s disk.'),
      originalScan: detail.describe('Name of the scan this file was made from, e.g. "img100".'),
      printSize: detail.describe('Size of the paper print, e.g. "9 × 13 cm".'),
      back: detail.describe('Text on the back of the print, word for word.'),
      replace: z.boolean().optional().describe('true: allow replacing or removing values that are there. Only when the user wants that.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ photoId, replace, ...input }) => {
    try {
      let sent: PhotoPatch | undefined, before = {}, now = {};
      const { patch: written, photo: changed } = await changePhoto(await writerFor(), photoId, photo => {
        const patch = planFileDetails(photo, input, replace), scanId = shownScanId(photo), stored = photo.fileDetails?.[scanId], given = EDITABLE.filter(field => input[field] !== undefined);
        now = Object.fromEntries(given.map(field => [field, input[field]!.trim() || null]));
        // The plan runs again when no answer came to a save that went through: then this is what was there before it.
        if (!Object.keys(patch).length && sent) return null;
        before = Object.fromEntries(given.map(field => [field, stored?.[field] ?? null]));
        if (!Object.keys(patch).length) return null;
        return sent = patch;
      });
      // Planned a change, and then found it made: saved without an answer, or by somebody else in between.
      const saved = written ? true : sent ? 'unknown' : false;
      return json({ saved, ...changed, before, now, note: saved === true ? 'Reload the app to see the change.' : saved ? 'The details are as asked now, but it is not known whether this call saved them or somebody else did at the same moment.' : 'Everything was already as asked, so nothing was written.' });
    } catch (error) { return failure(error); }
  });

  server.registerTool('set_needs_rescan', {
    title: 'Mark photos for a better scan',
    description: `Sets or clears the mark "Needs rescanning" on up to ${MAX_PHOTOS} photos, for a scan that is damaged or breaks off. ${onlyWhenAsked} ${lineForEach} The marked ones: search_photos with needsRescan.`,
    inputSchema: { photoIds: photoIdList.min(1).describe(`Up to ${MAX_PHOTOS}.`), needsRescan: z.boolean().describe('true sets the mark, false clears it.') },
    annotations: edits,
  }, ({ photoIds: given, needsRescan }) => savingPhotos(async (archive, ids) => ({ needsRescan, ...await saveEach(archive, new Map(ids.list(given).map(id => [id, photo => planNeedsRescan(photo, needsRescan)])), 'Reload the app to see the change.') })));

  const savesAtOnce = `${onlyWhenAsked} ${lineForEach}`;
  const moveShape = z.boolean().optional().describe('true: also take photos out of another series they are in. Only when the user wants that; otherwise they are refused.');

  server.registerTool('create_series', {
    title: 'Create a photo series',
    description: `Makes a new series of photos of one event (a wedding, a trip), from at least one photo; a photo is in one series at most. ${savesAtOnce} A name that another series has is refused. If only some photos could be saved, the series exists: go on with update_series as the note says.`,
    inputSchema: {
      name: z.string().max(MAX_SERIES_NAME).describe('Name of the series, in the archive\'s language (usually Slovak).'),
      photoIds: photoIdList.min(1).describe(`Up to ${MAX_PHOTOS}; add more with update_series.`),
      coverPhotoId: z.string().optional().describe('One of photoIds that stands for the series in the gallery. Default: the first one the app shows.'),
      move: moveShape,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, input => savingPhotos((archive, ids) => createSeries(archive, { ...input, photoIds: ids.list(input.photoIds), coverPhotoId: input.coverPhotoId && ids.one(input.coverPhotoId) })));

  server.registerTool('update_series', {
    title: 'Change a photo series',
    description: `Renames a series, sets its cover, adds photos or takes photos out. ${savesAtOnce} Photos that are taken out stay in the archive, and the app does not suggest this series for them again. A series without photos is gone. After an interruption send the same call again with the id of the series.`,
    inputSchema: {
      series: z.string().describe('Id or whole name, from list_series.'),
      name: z.string().max(MAX_SERIES_NAME).optional().describe('New name.'),
      coverPhotoId: z.string().optional().describe('The photo of the series that stands for it in the gallery.'),
      addPhotoIds: photoIdList.optional().describe(`Up to ${MAX_PHOTOS} together with removePhotoIds.`),
      removePhotoIds: photoIdList.optional(),
      move: moveShape,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, input => savingPhotos((archive, ids) => updateSeries(archive, {
    ...input, addPhotoIds: ids.list(input.addPhotoIds ?? []), removePhotoIds: ids.list(input.removePhotoIds ?? []), coverPhotoId: input.coverPhotoId && ids.one(input.coverPhotoId),
  })));

  server.registerTool('dissolve_series', {
    title: 'Dissolve a photo series',
    description: `Ends a series: its photos stay in the archive, but no longer belong together. ${savesAtOnce} After an interruption send the call again with the id of the series. If it then says "There is no series", the series is dissolved and nothing is left to do.`,
    inputSchema: { series: z.string().describe('Id or whole name, from list_series.') },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, ({ series }) => savingPhotos(archive => dissolveSeries(archive, series)));

  server.registerTool('suggest_face_name', {
    title: 'Suggest who a face is',
    description: 'Proposes a name for a face on a photo. Prefer a faceId from get_photo\'s facesWithoutTag; otherwise give the face centre as x/y percentages of the original scan (view_photo with version "original"; the restored version and its thumbnail may be cropped). Use a family-tree person when possible so the tag links to their card. When you think so but are not sure, say it with unconfirmed: true.',
    inputSchema: {
      photoId: z.string(),
      person: z.string().describe('Family-tree name or id, or a name not yet in the tree.'),
      faceId: z.string().optional(),
      x: z.number().min(0).max(100).optional(),
      y: z.number().min(0).max(100).optional(),
      unconfirmed: z.boolean().optional().describe('true: not sure that it is this person. Send the same person and face again to add the mark to your own waiting suggestion, or with false to take it off.'),
    },
    annotations: suggests,
  }, async ({ photoId, person, faceId, x, y, unconfirmed }) => {
    try {
      const open = await writerFor(), tree = await open.source.loadFamilyTree();
      let tagId = '', name = '';
      const { photo } = await changePhoto(open, photoId, stored => {
        const plan = planFaceName(stored, tree, { person, faceId, x, y, unconfirmed });
        tagId = plan.tag.id; name = plan.tag.name;
        return plan.patch;
      });
      return json({ saved: true, ...photo, faceTagId: tagId, name, note: pendingNote });
    } catch (error) { return failure(error); }
  });

  const treeTool = (kind: 'relative' | 'details') => async (input: any) => {
    try {
      const { source, writer } = await writerFor();
      // Photos are only needed to check the evidence.
      const [tree, photos] = await Promise.all([source.loadFamilyTree(true), input.basedOnPhotoIds?.length ? source.loadPhotos() : []]);
      const known = new Set(photos.map(photo => photo.id)), ids = photoIds(photos), basedOnPhotoIds = ids.list(input.basedOnPhotoIds ?? []);
      let suggestion: any, pending: any[] = [];
      await writer.updateTreeSuggestions(current => {
        const plan = planTreeSuggestion(tree, current, { ...input, basedOnPhotoIds, kind }, known);
        suggestion = plan.suggestion;
        pending = plan.next.suggestions;
        return plan.next;
      }).catch(error => { throw ids.inError(error); });
      return json(ids.inAnswer({
        saved: true, suggestionId: suggestion.id, personId: suggestion.newPersonId || suggestion.relativeId || suggestion.personId,
        summary: describeTreeSuggestion(tree, suggestion, 'en', projectTree(tree, pending)), note: pendingNote,
      }));
    } catch (error) { return failure(error); }
  };

  server.registerTool('suggest_relative', {
    title: 'Suggest a family-tree relative',
    description: 'Proposes adding a relative to the family tree: "name" as parent, spouse or child of an existing "person". If "name" is already in the tree, this proposes linking them. "person" and "name" may also be people who are only suggested so far: use the personId this tool returned, and add children, grandchildren and so on without waiting for confirmation. Suggest the closest generation first; the app shows such a branch together and can confirm it in one step. For a new person give the birthDate and maidenName you know. The suggestion waits in the tree\'s Suggestions list until confirmed.',
    inputSchema: {
      person: z.string().describe('Person the relative attaches to: name or id, in the tree or suggested earlier.'),
      relation: z.enum(['parent', 'spouse', 'child']).describe('What "name" is to "person".'),
      name: z.string().describe('Full name of the relative, or the id of someone already in the tree (needed when several people share the name). Without years.'),
      newPerson: z.boolean().optional().describe('True when this is someone else than the person who already has this name. Give a birthDate or maidenName that differs: full name, maiden name and birth date together must be unique.'),
      ...detailsShape,
      ...evidenceShape,
    },
    annotations: suggests,
  }, treeTool('relative'));

  server.registerTool('suggest_person_details', {
    title: 'Suggest details for a person',
    description: 'Proposes birth/death dates, places, maiden name or gender for someone in the family tree, or for someone suggested earlier (by personId). Only fills empty details (places are added); a value that differs from an existing one is refused.',
    inputSchema: { person: z.string().describe('Name or id.'), ...detailsShape, ...evidenceShape },
    annotations: suggests,
  }, treeTool('details'));

  server.registerTool('list_tree_suggestions', {
    title: 'List pending tree suggestions',
    description: 'Family-tree suggestions waiting for review, with ids for withdraw_suggestion. "personId" is the person each one adds, links or completes; "waitsFor" lists suggestions that have to be confirmed first. (Pending photo suggestions: search_photos with withPendingSuggestions.)',
    inputSchema: {},
    annotations: readOnly,
  }, async () => {
    try {
      const source = await archive();
      if (!source.source.writer) return json({ suggestions: [], note: source.source.refusal ?? 'Tree suggestions are only kept in the hosted archive.' });
      const [tree, current] = await Promise.all([source.loadFamilyTree(), source.source.writer.loadTreeSuggestions()]);
      const projected = projectTree(tree, current.suggestions);
      return json({ suggestions: current.suggestions.map(suggestion => {
        const problem = treeSuggestionsProblem(tree, withNeeds([suggestion], current.suggestions));
        const waitsFor = suggestionNeeds(suggestion, current.suggestions).map(need => need.id);
        return {
        id: suggestion.id, ...describeTreeSuggestion(tree, suggestion, 'en', projected),
        personId: suggestion.newPersonId || suggestion.relativeId || suggestion.personId,
        ...(waitsFor.length ? { waitsFor } : {}),
        suggestedBy: suggestion.suggestedBy || 'unknown', createdAt: suggestion.createdAt,
        ...(suggestion.reason ? { reason: suggestion.reason } : {}),
        ...(problem ? { problem: `No longer fits the tree (${problem})` } : {}),
        };
      }) });
    } catch (error) { return failure(error); }
  });

  server.registerTool('withdraw_suggestion', {
    title: 'Withdraw a suggestion',
    description: 'Removes one of Claude\'s own pending suggestions: a photo field (date, location, description), a suggested face tag (faceTagId from get_photo), or a tree suggestion (id from list_tree_suggestions), together with any that build on it. Confirmed data and the app\'s own suggestions are never touched.',
    inputSchema: {
      photoId: z.string().optional(),
      field: z.enum(['date', 'location', 'description']).optional(),
      faceTagId: z.string().optional(),
      treeSuggestionId: z.string().optional(),
    },
    annotations: { ...suggests, destructiveHint: true },
  }, async ({ photoId, field, faceTagId, treeSuggestionId }) => {
    try {
      const open = await writerFor(), { writer } = open;
      if (treeSuggestionId) {
        let alsoWithdrawn: string[] = [];
        await writer.updateTreeSuggestions(current => {
          const next = planWithdrawTreeSuggestion(current, treeSuggestionId);
          const kept = new Set(next.suggestions.map(suggestion => suggestion.id));
          alsoWithdrawn = current.suggestions.map(suggestion => suggestion.id).filter(id => id !== treeSuggestionId && !kept.has(id));
          return next;
        });
        return json({ withdrawn: true, treeSuggestionId, ...(alsoWithdrawn.length ? { alsoWithdrawn } : {}) });
      }
      if (!photoId) throw new Error('Give photoId with field or faceTagId, or a treeSuggestionId.');
      const tree = faceTagId ? await open.source.loadFamilyTree() : undefined;
      const { photo } = await changePhoto(open, photoId, stored => planWithdrawFromPhoto(stored, { field, faceTagId }, tree));
      return json({ withdrawn: true, ...photo, ...(field ? { field } : { faceTagId }) });
    } catch (error) { return failure(error); }
  });

  const personList = z.array(z.object({
    person: z.string().describe('Family-tree name or id, or the name of someone not in the tree. Without years.'),
    unconfirmed: z.boolean().optional().describe('true: marked as a guess.'),
  })).max(50);
  const documentShape = {
    name: z.string().max(MAX_DOCUMENT_NAME).optional().describe('Short name of the document, e.g. "List z frontu" or "Vysvedčenie, 3. ročník".'),
    date: z.string().optional().describe('When it was written or issued: YYYY, YYYY-MM or YYYY-MM-DD.'),
    location: z.string().max(MAX_DOCUMENT_NAME).optional().describe('Place.'),
    authors: personList.optional().describe('Who wrote or issued it: the complete list.'),
    recipients: personList.optional().describe('Who it was for: the complete list.'),
    description: z.string().max(MAX_DOCUMENT_TEXT).optional().describe('What it is and what it is about, in the archive\'s language (usually Slovak).'),
    notes: z.string().max(MAX_DOCUMENT_TEXT).optional().describe('Internal notes for the family, shown only in the editor, e.g. a transcription.'),
    dateUnconfirmed: z.boolean().optional().describe('true: marks the date as a guess.'),
    locationUnconfirmed: z.boolean().optional().describe('true: marks the place as a guess.'),
  };

  server.registerTool('update_document', {
    title: 'Edit a document\'s details',
    description: `Sets the name, date, place, authors, recipients, description or notes of a document. ${onlyWhenAsked} Enter only what the pages or the user support, and mark guesses as unconfirmed. Only the given details change. A detail that already has a value is replaced, cleared (empty text or list) or loses people only with replace: true; otherwise the whole call is refused and nothing is saved.`,
    inputSchema: {
      documentId: z.string(), ...documentShape,
      replace: z.boolean().optional().describe('true: allow replacing or clearing existing values. Only when the user wants that.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ documentId, replace, ...input }) => {
    try {
      const { source, writer } = await writerFor();
      const tree = await source.loadFamilyTree();
      let changed: string[] = [];
      await writer.updateDocument(documentId, document => {
        const plan = planDocumentUpdate(document, tree, input, replace);
        changed = plan.changed;
        return plan.patch;
      });
      source.invalidate();
      return json({ saved: true, documentId, changed, note: 'Reload the app to see it.' });
    } catch (error) { return failure(error); }
  });

  if (options.localFileUploads) {
    const documentUploader = async () => {
      const source = await archive();
      const { uploader, writer } = source.source;
      if (!uploader || !writer) throw new Error('Documents can only be added to the hosted archive. This server is reading an archive folder (--folder / FTB_ARCHIVE_FOLDER).');
      source.invalidate();
      return { source, uploader, writer };
    };
    const pathsShape = z.array(z.string()).min(1).max(20).describe('Absolute paths of scans on this computer, in reading order. Every page of a TIFF becomes a page.');
    const adds = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

    server.registerTool('create_document', {
      title: 'Create a document',
      description: 'Creates one document from local scans (JPEG, PNG, GIF, WebP, BMP, AVIF, TIFF), as the app\'s Add document does, optionally with its details, and saves at once. All files become pages of this one document, in the given order. If a file cannot be read, nothing is saved. For more than 20 files continue with add_document_pages. The scans of one letter or booklet belong in one document. Only files the user asked for; check search_documents for duplicates first.',
      inputSchema: { paths: pathsShape, ...documentShape },
      annotations: adds,
    }, async ({ paths, ...input }) => {
      try {
        const { source, uploader } = await documentUploader();
        const id = randomUUID();
        // Details are checked before anything is stored.
        const empty = newDocument(id, []);
        const details = Object.values(input).some(value => value !== undefined && value !== '' && !(Array.isArray(value) && !value.length))
          ? planDocumentUpdate(empty, await source.loadFamilyTree(), input).patch : {};
        const pages = await storeDocumentPages(uploader, id, await prepareDocumentPages(paths));
        await uploader.createDocument({ ...empty, ...details, pages });
        source.invalidate();
        return json({ created: true, documentId: id, pages: pages.length, note: 'Reload the app to see the new document.' });
      } catch (error) { return failure(error); }
    });

    server.registerTool('add_document_pages', {
      title: 'Add pages to a document',
      description: 'Adds local scans to the end of a document, in the given order, and saves at once. If a file cannot be read, nothing is saved. Only files the user asked for. Pages are reordered, moved to another document and removed in the app.',
      inputSchema: { documentId: z.string(), paths: pathsShape },
      annotations: adds,
    }, async ({ documentId, paths }) => {
      try {
        const { source, uploader, writer } = await documentUploader();
        await loadDocument(documentId);
        const pages = await storeDocumentPages(uploader, documentId, await prepareDocumentPages(paths));
        let pageCount = 0;
        await writer.updateDocument(documentId, document => {
          const next = [...document.pages, ...pages];
          pageCount = next.length;
          return { pages: next };
        });
        source.invalidate();
        return json({ saved: true, documentId, added: pages.length, pageCount, note: 'Reload the app to see them.' });
      } catch (error) { return failure(error); }
    });
  }

  if (options.localFileUploads) server.registerTool('upload_photos', {
    title: 'Upload photos',
    description: 'Adds local image files to the archive: JPEG, PNG, GIF, WebP, BMP and AVIF are stored unchanged; a TIFF becomes a full-size JPEG of its first page, named *.jpg. As with the app\'s Upload button, what the file says about itself (title, comment, keywords, camera…) is kept as its file details, together with the path you give; the date comes from its comment, marked as unsure when it is a guess, and place and description are only suggested until somebody confirms them. These are in suggestedFromFile in the result: do not suggest the same again. A TIFF that breaks off is marked as needing a rescan. The app finds faces and similar photos the next time it is open. Like the app, it does not skip duplicates: check search_photos first, and see sameNameInArchive in the result. Upload only files the user asked for, by absolute path.',
    inputSchema: {
      paths: z.array(z.string()).min(1).max(50).describe('Absolute paths of image files on this computer.'),
      rescanOf: z.string().min(1).optional().describe('Id of the photo in the archive that this file is a better scan of; then give exactly one path. The new photo stands first under Duplicates in the app, next to the old one. Nothing is replaced or joined by this.'),
      automaticSuggestions: z.boolean().optional().describe('Like uploading in the app\'s Automatic suggestion mode: the app then proposes faces and date/place for these photos. Default false (Manual).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ paths, rescanOf, automaticSuggestions }) => {
    try {
      const source = await archive();
      const uploader = source.source.uploader;
      if (!uploader) throw new Error('Photos can only be uploaded to the hosted archive. This server is reading an archive folder (--folder / FTB_ARCHIVE_FOLDER).');
      if (rescanOf !== undefined && paths.length !== 1) throw new Error('rescanOf needs exactly one path: the better scan of that photo.');
      if (rescanOf !== undefined) source.invalidate(); // the photo may have been joined or deleted just now
      const photos = await source.loadPhotos(), ids = photoIds(photos), better = rescanOf === undefined ? undefined : ids.one(rescanOf);
      if (better !== undefined && !photos.some(({ id }) => id === better)) throw new Error(`No photo with id "${rescanOf}".`);
      const existingNames = new Set(photos.map(photo => (photo.fileName || '').toLowerCase()));
      const results: Record<string, unknown>[] = [];
      let signedOut: string | undefined; // no more photos can be uploaded, but those before are there
      for (const filePath of paths) {
        if (signedOut) { results.push({ file: filePath, uploaded: false, error: signedOut }); continue; }
        try {
          if (!path.isAbsolute(filePath)) throw new Error('Give an absolute path.');
          const prepared = await prepareUploadFile(filePath);
          const id = generatePhotoId();
          const originalUrl = await uploader.uploadImage(`photos/${id}/original`, prepared.bytes, prepared.contentType);
          const record = { ...newPhotoRecord(id, originalUrl, prepared, automaticSuggestions ?? false), ...(better === undefined ? {} : { rescanOf: better }) };
          const withDetails = await uploader.createPhoto(record);
          const suggested = Object.entries(record.aiMetadata ?? {}).map(([field, suggestion]) => [field === 'dateOfPhoto' ? 'date' : field, suggestion?.value]);
          results.push({
            file: filePath, uploaded: true, photoId: id, fileName: prepared.fileName, convertedFromTiff: prepared.converted,
            date: record.dateOfPhoto || 'unknown', ...(record.unconfirmed?.date ? { dateUnconfirmed: true } : {}), ...(suggested.length ? { suggestedFromFile: Object.fromEntries(suggested) } : {}),
            ...(!prepared.details ? { fileDetails: 'not saved: they could not be read from the file' } : withDetails ? {} : { fileDetails: 'not saved: the archive does not take file details right now, and they are not read later' }), sizeBytes: prepared.bytes.length,
            ...(prepared.brokenOff ? { needsRescan: 'The scan breaks off, so it is marked as needing a rescan.' } : {}),
            ...(existingNames.has(prepared.fileName.toLowerCase()) ? { sameNameInArchive: true } : {}),
          });
          existingNames.add(prepared.fileName.toLowerCase());
        } catch (error) {
          if (error instanceof AuthError) signedOut = `Not uploaded: ${error.message}`;
          results.push({ file: filePath, uploaded: false, error: signedOut ?? (error as Error).message });
        }
      }
      source.invalidate();
      const uploaded = results.filter(result => result.uploaded).length;
      const note = [
        'Reload the app to see the new photos.',
        ...(better === undefined ? [] : ['The new scan stands first under Duplicates, next to the photo it is a better scan of. The owner decides there whether they become one photo.']),
      ].join(' ');
      return json(ids.inAnswer({ uploaded, failed: results.length - uploaded, ...(uploaded && better !== undefined ? { rescanOf: better } : {}), results, note: uploaded ? note : undefined }));
    } catch (error) { return failure(error); }
  });

  return server;
};
