import { useEffect, useState } from 'react';
import type { ScanMatch } from '../types';
import { createDuplicateChecker } from '../services/duplicateCheck';
import { similaritySourceRevision } from '../services/sceneEmbedding';
import type { DuplicatePair } from '../utils/duplicatePairs';
import { SHOWN_FROM } from '../utils/duplicateSearch';

/** How long somebody waits, from when the pair is shown. Another job may be busy with a download that stands still, and the comparison would never get its turn. */
const PATIENCE = 20_000;

/** `match`: undefined while the two are being compared, null when they cannot be lined up, or nobody knows as comparing `failed`. */
export interface LinedUp { match: ScanMatch | null | undefined; failed: boolean; again: () => void }
/** The match of the pair, looked for now if the check has none. */
export const useLinedUp = (pair: DuplicatePair | undefined): LinedUp => {
  const key = pair && !pair.match ? JSON.stringify([pair.first, pair.second].map(photo => [photo.id, similaritySourceRevision(photo)])) : undefined;
  const [found, setFound] = useState<{ key: string; match: ScanMatch | null; failed: boolean }>();
  const known = key !== undefined && found?.key === key ? found : undefined;
  useEffect(() => {
    if (!pair || key === undefined || known) return;
    const stop = new AbortController(), checker = createDuplicateChecker(1);
    let gone = false;
    const timeout = setTimeout(() => stop.abort(new Error('It took too long.')), PATIENCE);
    const end = () => { clearTimeout(timeout); checker.dispose(); };
    checker.matchPhotos(pair.first, pair.second, undefined, stop.signal)
      .then(match => ({ match: match && match.similarity >= SHOWN_FROM ? match : null, failed: false }), error => {
        if (!gone) console.warn('Two scans could not be compared.', stop.signal.reason ?? error);
        return { match: null, failed: true };
      })
      .then(result => { end(); if (!gone) setFound({ key, ...result }); });
    return () => { gone = true; stop.abort(); end(); };
  }, [key, !known]);
  return pair?.match ? { match: pair.match, failed: false, again: () => {} } : { match: known?.match, failed: known?.failed ?? false, again: () => setFound(undefined) };
};
