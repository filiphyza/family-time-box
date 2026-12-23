import { storageService } from '/services/storageService.ts';

// Another tab or program can still replace the file between opening and reading it. Only that is tried again, for about a second.
const read = async handle => {
  for (let left = 20; ; left--) {
    try { return JSON.parse(await (await handle.getFile()).text()); }
    catch (error) {
      if (error?.name !== 'NotReadableError' || !left) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
};

/**
 * Runs in the page: the records in a JSON file of a folder archive. It takes its turn among the app's own
 * writes: while the app replaces the file, it cannot be read, or is not there for a moment.
 */
export const readArchiveFile = handle => {
  const result = storageService.writeQueue.then(() => read(handle));
  storageService.writeQueue = result.then(() => {}, () => {});
  return result;
};
