// What a restoration can be asked for. The brief itself (restorationPrompt.ts) is only needed once
// one starts, so it is not part of the first download.
import { loadOnDemand } from '../utils/lazyLoad';

export const loadRestorationBrief = loadOnDemand(() => import('./restorationPrompt'));

// FLUX Kontext reads at most ~512 prompt tokens, so the family's notes stay short.
export const MAX_RESTORATION_NOTES = 400;

export type QuarterTurns = 0 | 1 | 2 | 3;

export const RESTORATION_PRESETS = ['defects', 'sharpen', 'keepBw', 'borders', 'contrast', 'skin'] as const;
export type RestorationPreset = typeof RESTORATION_PRESETS[number];

export interface RestorationOptions {
  /** What is being restored; a photo unless said otherwise. */
  kind?: 'photo' | 'document';
  /** Free-text notes from the family, e.g. "sharpen the faces", "the coat was #2b3a67". */
  notes?: string;
  /** The ready-made wishes that are switched on. */
  presets?: readonly RestorationPreset[];
  /** Clockwise quarter turns, applied to the scan locally before it is sent. */
  rotation?: QuarterTurns;
  /** The photo was measured to be black and white, however yellowed. Unset when it is in color or unclear. */
  monochrome?: boolean;
}

/** Whether it matters for the brief if the photo is black and white. */
export const asksToKeepBw = ({ presets = [], kind = 'photo' }: RestorationOptions): boolean => kind === 'photo' && presets.includes('keepBw');

export const normalizeQuarterTurns = (value: unknown): QuarterTurns => {
  const turns = Number(value);
  if (!Number.isInteger(turns)) return 0;
  return (((turns % 4) + 4) % 4) as QuarterTurns;
};
