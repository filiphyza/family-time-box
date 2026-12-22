import { useEffect, useLayoutEffect, useRef } from 'react';

/** Keeps the page behind an open photo still, without the layout shifting when the scrollbar goes away. */
export const usePageScrollLock = (locked: boolean) => {
  useLayoutEffect(() => {
    if (!locked) return;
    const { body, documentElement } = document;
    const before = { overflow: body.style.overflow, paddingRight: body.style.paddingRight };
    const scrollbar = window.innerWidth - documentElement.clientWidth;
    body.style.overflow = 'hidden';
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;
    return () => { Object.assign(body.style, before); };
  }, [locked]);
};

/** Modal <dialog>s handle their own Escape and arrow keys. */
export const modalDialogOpen = () => Boolean(document.querySelector('dialog[open]'));

/** Runs `onEscape` unless something open above (a list, a menu, a dialog) already used the key. */
export const useEscapeKey = (onEscape: () => void, enabled = true) => {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || modalDialogOpen()) return;
      event.preventDefault();
      handler.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
};
