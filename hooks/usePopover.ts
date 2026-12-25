import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * A list that opens under a button, at page level (the toolbar clips its own box). It closes on a click
 * elsewhere or Escape (focus returns to the button) and follows the button while the page moves.
 */
export const usePopover = (open: boolean, onClose: () => void, minWidth: (buttonWidth: number) => number, align: 'start' | 'end' = 'start') => {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { const target = event.target as Node; if (!trigger.current?.contains(target) && !panel.current?.contains(target)) onClose(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey, true); };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const box = trigger.current!.getBoundingClientRect();
      const width = Math.max(box.width, minWidth(box.width));
      setPlace({ left: align === 'end' ? Math.max(8, box.right - width) : Math.min(box.left, window.innerWidth - width - 8), top: box.bottom + 4, width });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [open]);

  return { trigger, panel, place };
};
