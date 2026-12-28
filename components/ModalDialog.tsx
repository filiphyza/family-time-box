import React, { useId, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { Language } from '../types';
import { usePageScrollLock } from '../hooks/useOverlay';
import { translations } from '../utils/translations';

interface Props { title: string; note?: React.ReactNode; language: Language; busy?: boolean; wide?: boolean; onClose: () => void }
/** A dialog above everything, also above an open photo. Escape and Close do nothing while it is busy. */
export const ModalDialog: React.FC<React.PropsWithChildren<Props>> = ({ title, note, language, busy = false, wide = false, onClose, children }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  usePageScrollLock(true);
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    className={`m-auto max-h-[calc(100dvh-24px)] ${wide ? 'w-[min(1120px,calc(100vw-24px))]' : 'w-[min(520px,calc(100vw-24px))]'} overflow-y-auto border border-hairline bg-paper p-5 text-left font-ui text-ink shadow-float backdrop:bg-[var(--scrim)] sm:p-6`}>
    <div className="mb-5 flex items-start justify-between gap-3">
      <div className="min-w-0"><h2 id={titleId} className="text-xl font-semibold">{title}</h2>{note && <p className="break-words text-sm text-ink-soft">{note}</p>}</div>
      <button type="button" aria-label={translations[language].close} disabled={busy} onClick={onClose} className="-mr-2 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded text-ink-soft hover:text-ink disabled:opacity-45"><X size={20} aria-hidden="true" /></button>
    </div>
    <div className="space-y-5">{children}</div>
  </dialog>;
};
