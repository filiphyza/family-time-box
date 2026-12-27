import React from 'react';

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

/**
 * Saves an image as `name` with the extension of its real format. Browsers ignore the link's own
 * file name for another origin (cloud storage), so the image is read first and saved from the page.
 */
export const DownloadLink: React.FC<Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'download' | 'onClick'> & { href: string; name: string }> = ({ href, name, ...rest }) => {
  const save = async (event: React.MouseEvent) => {
    event.preventDefault();
    const link = document.createElement('a');
    try {
      const response = await fetch(href);
      if (!response.ok) throw new Error(`The image could not be read (${response.status}).`);
      const image = await response.blob();
      link.download = `${name}.${await extensionOf(image)}`;
      link.href = URL.createObjectURL(image);
      // The browser may still be reading it when the click returns.
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    } catch (error) {
      console.warn('Could not download the image; opening it instead.', error);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener';
    }
    link.click();
  };
  return <a {...rest} href={href} download={name} onClick={save} />;
};
