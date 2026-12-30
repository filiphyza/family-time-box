import type { Photo } from '../types';
import { detailsOfShownScan, EDITABLE, type EditableDetail } from './fileDetails';
import { hasScan } from './fileSource';
import { holdInput } from './unsavedWork';

/** `using`: what the field got from it. It stays in the list until that is saved. */
export interface KeptText { scanId: string; field: EditableDetail; value: string; using?: string }

/**
 * Texts typed about a scan that somebody else replaced meanwhile, by photo. They stay while the page is open, until
 * the person uses or discards them; a reload asks first.
 */
const kept = new Map<string, readonly KeptText[]>();
const NONE: readonly KeptText[] = [];
const listeners = new Set<() => void>();
let release: (() => void) | undefined;

export const keptTexts = (photoId: string): readonly KeptText[] => kept.get(photoId) ?? NONE;
export const onKeptTexts = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const put = (photoId: string, texts: readonly KeptText[]) => {
  if (texts.length) kept.set(photoId, texts); else kept.delete(photoId);
  if (kept.size) release ??= holdInput(); else { release?.(); release = undefined; }
  listeners.forEach(listener => listener());
};

export const keepText = (photoId: string, text: KeptText) => {
  const texts = keptTexts(photoId);
  if (text.value.trim() && !texts.some(({ field, value, using }) => field === text.field && (value === text.value || using === text.value))) put(photoId, [...texts, text]);
};
export const dropText = (photoId: string, text: KeptText) => put(photoId, keptTexts(photoId).filter(item => item !== text));

/** Keeps what `photo` says about scans that `latest` does not have any more, except what is saved already. */
export const keepGoneTexts = (latest: Photo, saved: Photo, photo: Photo) => {
  for (const [scanId, details] of Object.entries(photo.fileDetails ?? {})) if (!hasScan(latest, scanId)) for (const field of EDITABLE) {
    const value = details?.[field];
    if (value && value !== saved.fileDetails?.[scanId]?.[field] && value !== detailsOfShownScan(latest)?.[field]) keepText(photo.id, { scanId, field, value });
  }
};
