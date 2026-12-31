import { useEffect, useState } from 'react';
import type { ScanMatch } from '../types';
import { createDuplicateChecker } from '../services/duplicateCheck';
import { similaritySourceRevision } from '../services/sceneEmbedding';
import type { DuplicatePair } from '../utils/duplicatePairs';
import { SHOWN_FROM } from '../utils/duplicateSearch';

/** The match of the pair, looked for now if the check has none: undefined until that is done, null when the two cannot be lined up. */
export const useLinedUp = (pair: DuplicatePair | undefined): ScanMatch | null | undefined => {
  const key = pair && !pair.match ? JSON.stringify([pair.first, pair.second].map(photo => [photo.id, similaritySourceRevision(photo)])) : undefined;
  const [found, setFound] = useState<{ key: string; match: ScanMatch | null }>();
  useEffect(() => {
    if (!pair || key === undefined || found?.key === key) return;
    const stop = new AbortController(), checker = createDuplicateChecker(1);
    checker.matchPhotos(pair.first, pair.second, undefined, stop.signal).catch(error => {
      if (!stop.signal.aborted) console.warn('Two scans could not be compared.', error);
      return null;
    }).then(match => {
      checker.dispose();
      if (!stop.signal.aborted) setFound({ key, match: match && match.similarity >= SHOWN_FROM ? match : null });
    });
    return () => { stop.abort(); checker.dispose(); };
  }, [key]);
  return pair?.match ?? (key !== undefined && found?.key === key ? found.match : undefined);
};
