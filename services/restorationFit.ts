import type { RestoredFrame } from '../types';
import type { FitRequest, FitResult } from '../workers/restorationFit.worker';
import { getImageDetails } from './captionPrompt';

/** A restored picture, and which part of the scan it shows (missing: all of it). */
export interface Restoration { image: string; frame?: RestoredFrame }

const PATIENCE = 60_000;

const toDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/**
 * Image models answer in fixed formats and may stretch a picture to fill one. The returned function gives a
 * restored picture its proportions back and says which part of the scan it shows. Call this before the paid
 * request: its script is loaded by then. It never fails, because a paid picture must not be lost: one that cannot
 * be measured stays as it is.
 */
export const prepareFit = () => {
  let worker: Worker | undefined;
  try { worker = new Worker(new URL('../workers/restorationFit.worker.ts', import.meta.url), { type: 'module' }); }
  catch { /* Not in a browser, or one without module workers. */ }
  let failed: unknown;
  if (worker) worker.onerror = event => { failed = event.message || 'The worker could not start.'; };
  return {
    close: () => worker?.terminate(),
    fit: async (scan: FitRequest['scan'], image: string): Promise<Restoration> => {
      if (!worker) return { image };
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        if (failed) throw failed;
        const restored = await getImageDetails(image);
        const result = await new Promise<FitResult>((resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('It took too long.')), PATIENCE);
          worker.onerror = event => reject(new Error(event.message || 'The worker failed.'));
          worker.onmessage = ({ data }) => data.result ? resolve(data.result) : reject(new Error(data.error));
          worker.postMessage({ scan, restored } satisfies FitRequest);
        });
        if (!result.matched) console.warn('The restored picture could not be matched to the scan, so its proportions are unchecked.');
        return { image: result.image ? await toDataUrl(result.image) : image, ...(result.frame ? { frame: result.frame } : {}) };
      } catch (error) {
        console.warn('Could not check the proportions of the restored picture.', error);
        return { image };
      } finally { clearTimeout(timeout); }
    },
  };
};
