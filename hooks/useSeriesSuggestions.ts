import { useEffect, useRef, useState } from 'react';
import type { Photo } from '../types';
import type { SeriesFinder, SeriesSuggester } from '../utils/seriesSuggestions';
import { loadOnDemand } from '../utils/lazyLoad';

const nothing: SeriesSuggester = () => [];
// Not part of the first download: relatives and the sign-in page never need the rules.
const loadRules = loadOnDemand(() => import('../utils/seriesSuggestions'));
const RETRY_MS = 10_000;

/** Works out in the background what can be suggested about series; a new function whenever that may have changed. */
export function useSeriesSuggestions({ photos, enabled, archiveKey }: { photos: Photo[]; enabled: boolean; archiveKey: number | string }): SeriesSuggester {
  const [suggester, setSuggester] = useState<{ archiveKey: number | string; suggest: SeriesSuggester }>({ archiveKey, suggest: nothing });
  const finder = useRef<{ archiveKey: number | string; finder: SeriesFinder } | null>(null);
  const ready = enabled && photos.length > 0;
  useEffect(() => {
    if (!ready) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      const rules = await loadRules().catch(() => null);
      if (stopped) return;
      // Offline, or a deploy replaced the file: suggestions can wait, so it says nothing.
      if (!rules) { timer = setTimeout(run, RETRY_MS); return; }
      if (finder.current?.archiveKey !== archiveKey) finder.current = { archiveKey, finder: new rules.SeriesFinder() };
      const current = finder.current.finder;
      const done = await current.update(photos, () => new Promise(resolve => setTimeout(resolve, 0)), () => stopped);
      if (done && !stopped) setSuggester({ archiveKey, suggest: photo => current.suggest(photo) });
    };
    // Typing changes the photos with every key; the comparison waits for a break.
    timer = setTimeout(run, 250);
    return () => { stopped = true; clearTimeout(timer); };
  }, [photos, ready, archiveKey]);
  return ready && suggester.archiveKey === archiveKey ? suggester.suggest : nothing;
}
