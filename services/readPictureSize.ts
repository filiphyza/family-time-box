import { pictureSize } from '../utils/pictureSize';
import { PictureLost, PictureUnavailable } from './storageService';

/** More than all the texts and colour tables that usually stand before the size. */
const MOST_OF_START = 1 << 18;
/** Width and height of the picture, for which only the start of it is loaded. Null when that does not tell. */
export const readPictureSize = async (url: string, signal?: AbortSignal): Promise<{ width: number; height: number } | null> => {
  let response: Response;
  try { response = await fetch(url, { signal }); }
  catch (cause) {
    if (url.startsWith('data:')) throw new PictureLost('A picture is damaged.', { cause });
    throw new PictureUnavailable('A picture could not be read.', { cause });
  }
  const reader = response.body?.getReader();
  try {
    if (response.status === 404) throw new PictureLost('A picture is not there.');
    if (!response.ok) throw new PictureUnavailable(`A picture could not be read (${response.status}).`);
    for (let start = new Uint8Array(); reader && start.length < MOST_OF_START;) {
      const { value, done } = await reader.read().catch(cause => { throw new PictureUnavailable('A picture could not be read.', { cause }); });
      if (done) break;
      const longer = new Uint8Array(start.length + value.length);
      longer.set(start); longer.set(value, start.length);
      const size = pictureSize(start = longer);
      if (size) return size;
    }
    return null;
  } finally { void reader?.cancel().catch(() => {}); } // the rest is not needed
};
