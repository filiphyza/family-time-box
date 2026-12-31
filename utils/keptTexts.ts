import type { Photo } from '../types';
import { detailsOfShownScan, EDITABLE, type EditableDetail } from './fileDetails';
import { hasScan } from './fileSource';
import { holdUnsent } from './unsavedWork';

/** `using`: what the field got from it. It stays in the list until that is saved. */
export interface KeptText { id: number; scanId: string; field: EditableDetail; value: string; using?: string }

/**
 * Texts typed about a scan that somebody else replaced meanwhile, by photo. They stay while the page is open, until
 * the person uses or discards them. Closing the page, signing out and opening another archive ask first.
 */
const kept = new Map<string, readonly KeptText[]>();
const NONE: readonly KeptText[] = [];
const listeners = new Set<() => void>();
let lastId = 0;
let release: (() => void) | undefined;

export const keptTexts = (photoId: string): readonly KeptText[] => kept.get(photoId) ?? NONE;
export const onKeptTexts = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const put = (photoId: string, texts: readonly KeptText[]) => {
  if (texts.length) kept.set(photoId, texts); else kept.delete(photoId);
  if (kept.size) release ??= holdUnsent(); else { release?.(); release = undefined; }
  listeners.forEach(listener => listener());
};

export const keepText = (photoId: string, text: Pick<KeptText, 'scanId' | 'field' | 'value'>) => {
  const texts = keptTexts(photoId), same = (item: KeptText) => item.field === text.field && item.value === text.value;
  if (!text.value.trim() || texts.some(same)) return;
  // Refused again: this has the kept text, and what else was in the field.
  const used = texts.findIndex(({ field, using }) => field === text.field && using === text.value);
  put(photoId, used < 0 ? [...texts, { ...text, id: ++lastId }] : texts.map((item, index) => index === used ? { ...text, id: item.id } : item));
};
export const dropText = (photoId: string, text: KeptText) => put(photoId, keptTexts(photoId).filter(item => item !== text));
/** Somebody else signed in: they are not for that person. */
export const clearTexts = () => { for (const photoId of [...kept.keys()]) put(photoId, NONE); };
/** The photo is gone. `toId`: the one that it was joined with. */
export const moveTexts = (fromId: string, toId?: string) => {
  if (toId) for (const { scanId, field, value } of keptTexts(fromId)) keepText(toId, { scanId, field, value });
  put(fromId, NONE);
};

/** `photo` was joined with `into`, maybe on another device. What was typed in it and is not to be seen there waits beside it. `saved`: `photo` as it was last stored. */
export const keepJoinedTexts = (into: Photo, saved: Photo, photo: Photo) => {
  for (const [scanId, details] of Object.entries(photo.fileDetails ?? {})) for (const field of EDITABLE) {
    const value = details?.[field];
    if (value && value !== saved.fileDetails?.[scanId]?.[field] && !Object.entries(into.fileDetails ?? {}).some(([name, there]) => hasScan(into, name) && there?.[field] === value)) keepText(into.id, { scanId, field, value });
  }
};
/** Keeps what `photo` says about scans that `latest` does not have any more, except what is saved already. */
export const keepGoneTexts = (latest: Photo, saved: Photo, photo: Photo) => {
  for (const [scanId, details] of Object.entries(photo.fileDetails ?? {})) if (!hasScan(latest, scanId)) for (const field of EDITABLE) {
    const value = details?.[field];
    if (value && value !== saved.fileDetails?.[scanId]?.[field] && value !== detailsOfShownScan(latest)?.[field]) keepText(photo.id, { scanId, field, value });
  }
};
