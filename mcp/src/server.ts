import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CachedArchive, imageReference, type ArchiveSource, type ImageVariant } from './archive';
import { readCredentials, credentialsFile } from './credentials';
import { FirestoreSource } from './firestoreSource';
import { FolderSource } from './folderSource';
import { runLogin } from './login';
import { archiveOverview, familyTreeView, listPeople, personDetail, photoDetail, searchPhotos } from './queries';

const VERSION = '1.0.0';
/** Images above this size are not sent; Claude's image input limit is about 5 MB after base64. */
export const MAX_IMAGE_BYTES = 3_750_000;

const INSTRUCTIONS = `Family Time Box is a private family photo archive (a Slovak family; many names, places and descriptions are in Slovak).
This connector is read-only.
- Photo dates are partial: YYYY, YYYY-MM or YYYY-MM-DD; "unknown" means undated.
- Relationship titles ("Grandfather", "Cousin"…) are seen from the archive owner, the family tree's starting person. To get how A is related to B, call get_person for A with relativeTo B.
- Anything under "suggested"/"unconfirmed" was proposed by the app's AI and has not been checked by the family. Never state it as fact.
- Names in "people" are confirmed tags. A person can be tagged on a photo without having a card in the family tree.
- Prefer thumbnails in view_photo; ask for "original" only when detail matters.`;

export const createServer = (archive: () => Promise<CachedArchive>) => {
  const server = new McpServer({ name: 'family-time-box', version: VERSION }, { instructions: INSTRUCTIONS });
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
  const failure = (error: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: (error as Error)?.message || String(error) }] });
  const load = async () => {
    const source = await archive();
    const [photos, tree] = await Promise.all([source.loadPhotos(), source.loadFamilyTree()]);
    return { source, photos, tree };
  };

  server.registerTool('archive_overview', {
    title: 'Archive overview',
    description: 'Counts and coverage of the family photo archive: photos per decade, undated photos, photos without people or with unnamed faces, pending AI suggestions, most frequent people, places and tags, family tree size. A good first call.',
    inputSchema: {},
    annotations: readOnly,
  }, async () => {
    try {
      const { source, photos, tree } = await load();
      return json(archiveOverview(photos, tree, source.source.description));
    } catch (error) { return failure(error); }
  });

  server.registerTool('search_photos', {
    title: 'Search photos',
    description: 'Find photos by words in the description, place, file name, tags or people (accents and case are ignored), by person, tag, place or date range, or find gaps (undated, no people, unnamed faces). Returns short summaries; use get_photo for details and view_photo to look at them.',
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

  server.registerTool('get_photo', {
    title: 'Get photo details',
    description: 'All metadata of one photo: date, place, description, confirmed people and face tags with family-tree ids, detected vs named faces, tags, unconfirmed AI suggestions, and which image versions exist.',
    inputSchema: { photoId: z.string().describe('Photo id from search_photos.') },
    annotations: readOnly,
  }, async ({ photoId }) => {
    try {
      const { photos, tree } = await load();
      const photo = photos.find(candidate => candidate.id === photoId);
      if (!photo) throw new Error(`No photo with id "${photoId}".`);
      return json(photoDetail(photo, tree));
    } catch (error) { return failure(error); }
  });

  server.registerTool('view_photo', {
    title: 'View photos',
    description: 'Returns the images so you can look at them: thumbnails by default (small, up to 8 at once), or the restored or original scan (up to 2 at once, large). Falls back to the thumbnail when a version is missing or too large.',
    inputSchema: {
      photoIds: z.array(z.string()).min(1).max(8).describe('Photo ids from search_photos.'),
      version: z.enum(['thumbnail', 'restored', 'original']).optional().describe('Default thumbnail.'),
    },
    annotations: readOnly,
  }, async ({ photoIds, version = 'thumbnail' }) => {
    try {
      if (version !== 'thumbnail' && photoIds.length > 2) throw new Error('Ask for at most 2 photos at a time in restored or original size, or use thumbnails.');
      const { source, photos } = await load();
      const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [];
      for (const id of photoIds) {
        const photo = photos.find(candidate => candidate.id === id);
        if (!photo) { content.push({ type: 'text', text: `${id}: no such photo.` }); continue; }
        const label = `${id} (${photo.dateOfPhoto || 'undated'}${photo.location ? `, ${photo.location}` : ''})`;
        const attempts: ImageVariant[] = version === 'thumbnail' ? ['thumbnail', 'original'] : [version, 'thumbnail'];
        let shown = false;
        const notes: string[] = [];
        for (const variant of attempts) {
          const reference = imageReference(photo, variant);
          if (!reference) { notes.push(`no ${variant} version`); continue; }
          try {
            const image = await source.loadImage(reference);
            if (image.data.length > MAX_IMAGE_BYTES) { notes.push(`${variant} is too large to send (${(image.data.length / 1e6).toFixed(1)} MB)`); continue; }
            content.push({ type: 'text', text: `${label}: ${variant}${notes.length ? ` (${notes.join('; ')})` : ''}` });
            content.push({ type: 'image', data: image.data.toString('base64'), mimeType: image.mimeType });
            shown = true;
            break;
          } catch (error) { notes.push(`${variant} could not be loaded: ${(error as Error).message}`); }
        }
        if (!shown) content.push({ type: 'text', text: `${label}: no image (${notes.join('; ')}).` });
      }
      return { content };
    } catch (error) { return failure(error); }
  });

  server.registerTool('list_people', {
    title: 'List people',
    description: 'Everyone in the family tree with birth and death dates, relationship to the archive owner and number of photos, plus names tagged on photos that have no family-tree card.',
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
    description: 'One family member: names (maiden name included), dates, places, parents, partners, siblings, children, relationship to the archive owner or to another person, and their photos, earliest first.',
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

  return server;
};

const argValue = (argv: string[], name: string) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

/** Folder when asked for (--folder or FTB_ARCHIVE_FOLDER), otherwise the hosted archive with the saved sign-in. */
export const resolveSource = async (argv: string[]): Promise<ArchiveSource> => {
  const folder = argValue(argv, '--folder') || process.env.FTB_ARCHIVE_FOLDER;
  if (folder) return new FolderSource(folder);
  const credentials = await readCredentials();
  if (!credentials) throw new Error(`Not signed in: no ${credentialsFile()}. Run "npm run mcp:login" in the Family Time Box app folder, then try again.`);
  return new FirestoreSource(credentials);
};

const main = async () => {
  const argv = process.argv.slice(2);
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  if (argv[0] === 'login') {
    await runLogin(argv.slice(1), appRoot);
    return;
  }
  let archive: Promise<CachedArchive> | undefined;
  // Resolve lazily and retry after a failure, so signing in later works without a restart.
  const getArchive = () => {
    archive ??= resolveSource(argv).then(source => new CachedArchive(source));
    archive.catch(() => { archive = undefined; });
    return archive;
  };
  await createServer(getArchive).connect(new StdioServerTransport());
  console.error('Family Time Box MCP server running on stdio.');
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error((error as Error).message || error); process.exit(1); });
}
