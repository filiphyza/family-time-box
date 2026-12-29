import { useEffect, useState } from 'react';
import type { Photo } from '../types';

/** Loads the original; until it is there, `src` is the preview. */
export const useScan = ({ originalUrl, thumbnailUrl, thumbnailSource }: Photo) => {
  const [size, setSize] = useState<{ width: number; height: number } | 'failed' | null>(null);
  useEffect(() => {
    setSize(null);
    const image = new Image();
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => setSize('failed');
    image.src = originalUrl;
    return () => { image.onload = image.onerror = null; image.src = ''; };
  }, [originalUrl]);
  const failed = size === 'failed', loaded = failed ? null : size;
  // The preview of an enhanced version can show another part of the print, so no faces are cut from it.
  return { failed, size: loaded, src: loaded ? originalUrl : thumbnailUrl || originalUrl, showsScan: Boolean(loaded) || thumbnailSource === 'original' };
};
