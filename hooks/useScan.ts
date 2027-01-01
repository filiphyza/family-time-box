import { useEffect, useState } from 'react';
import type { Photo } from '../types';
import { readPictureSize } from '../services/readPictureSize';

interface State { size: { width: number; height: number } | null; loaded: boolean; failed: boolean }
const START: State = { size: null, loaded: false, failed: false };
export type Scan = ReturnType<typeof useScan>;

/** Loads the original; until it is there, `src` is the preview. Its size is known earlier, as it stands at the start of the file: an original can have 20 MB. */
export const useScan = ({ originalUrl, thumbnailUrl, thumbnailSource }: Photo) => {
  const [{ size, loaded, failed }, setState] = useState(START);
  useEffect(() => {
    setState(START);
    const stop = new AbortController(), image = new Image();
    image.onload = () => setState({ size: { width: image.naturalWidth, height: image.naturalHeight }, loaded: true, failed: false });
    image.onerror = () => setState(({ size }) => ({ size, loaded: false, failed: true }));
    void (async () => {
      // One after the other: browsers let a second request for the same address wait for the first one.
      if (/^https?:/.test(originalUrl)) try {
        const size = await readPictureSize(originalUrl, stop.signal);
        if (size && !stop.signal.aborted) setState(state => ({ ...state, size }));
      } catch { /* The picture itself will tell. */ }
      if (!stop.signal.aborted) image.src = originalUrl;
    })();
    return () => { stop.abort(); image.onload = image.onerror = null; image.src = ''; };
  }, [originalUrl]);
  // The preview of an enhanced version can show another part of the print, so no faces are cut from it.
  return { failed, size, src: loaded ? originalUrl : thumbnailUrl || originalUrl, showsScan: loaded || thumbnailSource === 'original' };
};
