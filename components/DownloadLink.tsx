import React, { useRef, useState } from 'react';
import type { DownloadDetails } from '../utils/downloadDetails';
import { loadOnDemand } from '../utils/lazyLoad';

const loadWriter = loadOnDemand(() => import('../utils/writeMetadata'));
/** How long a picture that is there waits for the scripts, so that one that never arrives does not hold it up for ever. */
const LONGEST_WAIT_MS = 10_000;

/** The file extension of an image by its first bytes: stored types and names can be wrong. */
const extensionOf = async (image: Blob) => {
  const bytes = new Uint8Array(await image.slice(0, 12).arrayBuffer());
  const text = String.fromCharCode(...bytes);
  if (text.startsWith('\xff\xd8\xff')) return 'jpg';
  if (text.startsWith('\x89PNG')) return 'png';
  if (text.startsWith('GIF8')) return 'gif';
  if (text.startsWith('RIFF') && text.slice(8) === 'WEBP') return 'webp';
  if (text.slice(4) === 'ftypavif') return 'avif';
  if (text.startsWith('BM')) return 'bmp';
  return image.type === 'image/svg+xml' ? 'svg' : 'jpg';
};

/** The image with its details, or undefined when it has to be saved as it is. */
const withDetails = async (image: Blob, preparing: Promise<[Awaited<ReturnType<typeof loadWriter>>, DownloadDetails]>) => {
  let timer: number | undefined;
  try {
    const late = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error('They took too long to load.')), LONGEST_WAIT_MS); });
    const [{ writeMetadata }, details] = await Promise.race([preparing, late]);
    const written = writeMetadata(new Uint8Array(await image.arrayBuffer()), details);
    return written ? new Blob([written], { type: image.type }) : undefined;
  } catch (error) {
    console.warn('Could not write the details into the image.', error);
    return undefined;
  } finally { window.clearTimeout(timer); }
};

type Props = Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'download' | 'onClick'> & {
  href: string; name: string;
  /** What to write into the saved image. Called at the click, so it can take what is shown then. */
  details?: () => Promise<DownloadDetails>;
  /** `details` can give only a part, so `onWithoutDetails` is called although they are written. */
  detailsIncomplete?: boolean;
  /** The image was saved, but without its details. */
  onWithoutDetails?: () => void;
};

/**
 * Saves an image as `name` with the extension of its real format. Browsers ignore the link's own
 * file name for another origin (cloud storage), so the image is read first and saved from the page.
 * With `details`, a click while the same image is being prepared does nothing.
 */
export const DownloadLink: React.FC<Props> = ({ href, name, details, detailsIncomplete, onWithoutDetails, ...rest }) => {
  const running = useRef(new Set<string>()), [, showRunning] = useState(0); // by address: another image may be shown before this one is saved
  const setRunning = (on: boolean) => { if (on) running.current.add(href); else running.current.delete(href); showRunning(count => count + 1); };
  const save = async (event: React.MouseEvent) => {
    event.preventDefault();
    if (!details) { await saveImage(); return; }
    if (running.current.has(href)) return;
    setRunning(true);
    try { await saveImage(Promise.all([loadWriter(), details()])); } finally { setRunning(false); }
  };
  const saveImage = async (preparing?: Parameters<typeof withDetails>[1]) => {
    preparing?.catch(() => {}); // reported when the image is there; it may not come at all
    const link = document.createElement('a');
    let complete = true;
    try {
      const response = await fetch(href);
      if (!response.ok) throw new Error(`The image could not be read (${response.status}).`);
      const image = await response.blob();
      const written = preparing && await withDetails(image, preparing);
      link.download = `${name}.${await extensionOf(image)}`;
      link.href = URL.createObjectURL(written ?? image);
      complete = !preparing || Boolean(written) && !detailsIncomplete;
      // The browser may still be reading it when the click returns.
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    } catch (error) {
      console.warn('Could not download the image; opening it instead.', error);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener';
    }
    link.click();
    if (!complete) onWithoutDetails?.();
  };
  return <a {...rest} aria-busy={details && running.current.has(href)} href={href} download={name} onClick={save} />;
};
