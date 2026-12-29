import { useEffect, useRef, useState } from 'react';
import type { Photo } from '../types';
import { SeriesFinder, type SeriesSuggester } from '../utils/seriesSuggestions';

const nothing: SeriesSuggester = () => [];

/** Works out in the background what can be suggested about series; a new function whenever that may have changed. */
export function useSeriesSuggestions({ photos, enabled, archiveKey }: { photos: Photo[]; enabled: boolean; archiveKey: number | string }): SeriesSuggester {
  const [suggester, setSuggester] = useState<{ archiveKey: number | string; suggest: SeriesSuggester }>({ archiveKey, suggest: nothing });
  const finder = useRef<{ archiveKey: number | string; finder: SeriesFinder } | null>(null);
  const ready = enabled && photos.length > 0;
  useEffect(() => {
    if (!ready) return;
    if (finder.current?.archiveKey !== archiveKey) finder.current = { archiveKey, finder: new SeriesFinder() };
    const current = finder.current.finder;
    let stopped = false;
    // Typing changes the photos with every key; the comparison waits for a break.
    const timer = setTimeout(async () => {
      const done = await current.update(photos, () => new Promise(resolve => setTimeout(resolve, 0)), () => stopped);
      if (done && !stopped) setSuggester({ archiveKey, suggest: photo => current.suggest(photo) });
    }, 250);
    return () => { stopped = true; clearTimeout(timer); };
  }, [photos, ready, archiveKey]);
  return ready && suggester.archiveKey === archiveKey ? suggester.suggest : nothing;
}
