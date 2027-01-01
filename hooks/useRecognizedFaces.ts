import { useEffect, useRef, useState } from 'react';
import type { FamilyTreePerson, Photo } from '../types';
import { SFACE_MODEL_ID } from '../services/faceRecognition';
import { ArchiveFaceMatcher, type FaceSuggester } from '../utils/recognizedFaces';

const nothing: FaceSuggester = () => [];

/** Finds the recognized faces without a tag on any photo; a new function whenever there may be other ones. */
export function useRecognizedFaces({ photos, familyPeople, enabled, archiveKey }: { photos: Photo[]; familyPeople: FamilyTreePerson[]; enabled: boolean; archiveKey: number | string }): FaceSuggester {
  const [suggester, setSuggester] = useState<{ archiveKey: number | string; version: number; suggest: FaceSuggester }>({ archiveKey, version: -1, suggest: nothing });
  const matcher = useRef<{ archiveKey: number | string; matcher: ArchiveFaceMatcher } | null>(null);
  const ready = enabled && photos.length > 0;
  useEffect(() => {
    if (!ready) return;
    if (matcher.current?.archiveKey !== archiveKey) matcher.current = { archiveKey, matcher: new ArchiveFaceMatcher(SFACE_MODEL_ID) };
    const current = matcher.current.matcher;
    let stopped = false;
    // Typing changes the photos with every key; the comparison waits for a break.
    const timer = setTimeout(async () => {
      const done = await current.update(photos, familyPeople, () => new Promise(resolve => setTimeout(resolve, 0)), () => stopped);
      const { version } = current;
      if (done && !stopped) setSuggester(before => before.archiveKey === archiveKey && before.version === version ? before : { archiveKey, version, suggest: photo => current.suggest(photo) });
    }, 250);
    return () => { stopped = true; clearTimeout(timer); };
  }, [photos, familyPeople, ready, archiveKey]);
  return suggester.archiveKey === archiveKey ? suggester.suggest : nothing;
}
