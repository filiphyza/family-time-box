import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CachedArchive, type ArchiveSource } from './archive';
import { readCredentials, credentialsFile } from './credentials';
import { FirestoreSource } from './firestoreSource';
import { FolderSource } from './folderSource';
import { runLogin } from './login';
import { createServer } from './tools';

// The local stdio server. The tools themselves live in tools.ts (shared with the hosted endpoint).
export { createServer, generatePhotoId, MAX_IMAGE_BYTES } from './tools';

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
