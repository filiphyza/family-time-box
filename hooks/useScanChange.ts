import { useEffect, useRef, useState } from 'react';
import type { Photo, ScanMatch } from '../types';
import { comparedPicture, createDuplicateChecker } from '../services/duplicateCheck';
import type { NewScan, ShowOptions } from '../services/scanStorage';
import { PhotoChangedElsewhere, PictureLost, PictureUnavailable, readPicture, ScanUnreadable, storageService } from '../services/storageService';
import { SHOWN_FROM } from '../utils/duplicateSearch';
import type { PeopleDirectory } from '../utils/personDirectory';
import { placePoint } from '../utils/scanPlacement';
import { saveTyped } from '../utils/typedText';
import { trackWork } from '../utils/unsavedWork';

/** What the owner is asked before another scan is shown: `lost` is the file of the present one. */
export type ScanQuestion = { about: 'apart' } | { about: 'unplaced'; names: string[]; rejections: number } | { about: 'lost'; keepsPositions: boolean };
export type ScanAction = 'add' | 'show' | 'separate' | 'delete';

/** Saves changes of the scans of `source`, the photo that was compared. The scan it shows is the first one in a match. */
export interface ScanChanges {
  add: (source: Photo, picture: NewScan, match: ScanMatch | null, options?: ShowOptions) => Promise<void>;
  show: (source: Photo, scanId: string, match: ScanMatch | null, options?: ShowOptions) => Promise<void>;
  separate: (source: Photo, scanId: string, match: ScanMatch | null) => Promise<void>;
  remove: (source: Photo, scanId: string) => Promise<void>;
}
type Failure = 'elsewhere' | 'unavailable' | 'other';

/** Changes the scans of the open photo: lines the pictures up, asks what has to be asked, saves, and tells how it went. */
export const useScanChange = ({ photo, directory, getCurrentPhoto, changes }: { photo: Photo; directory: PeopleDirectory; getCurrentPhoto: (id: string) => Photo | undefined; changes: ScanChanges }) => {
  const [step, setStep] = useState<'preparing' | 'comparing' | 'saving' | null>(null);
  const [action, setAction] = useState<ScanAction>('add');
  const [question, setQuestion] = useState<{ question: ScanQuestion; answer: (goOn: boolean) => void } | null>(null);
  const [result, setResult] = useState<'done' | { failure: Failure; error: unknown; retry: () => void } | null>(null);
  const running = useRef(false);
  const waiting = useRef<((goOn: boolean) => void) | null>(null);
  const left = useRef(false); // the photo was closed: nobody can answer any more
  useEffect(() => { left.current = false; return () => { left.current = true; waiting.current?.(false); }; }, []);

  const ask = (question: ScanQuestion) => new Promise<boolean>(resolve => {
    if (left.current) return resolve(false);
    waiting.current = goOn => { waiting.current = null; setQuestion(null); resolve(goOn); };
    setQuestion({ question, answer: waiting.current });
  });
  /** `work` resolves to false when the owner cancelled. */
  const run = (what: ScanAction, work: () => Promise<boolean>): Promise<void> => trackWork(async () => {
    if (running.current) return;
    running.current = true;
    saveTyped();
    setAction(what); setResult(null); setStep('preparing');
    try { if (await work()) setResult('done'); }
    catch (error) {
      console.error('Could not change the scans of a photo.', error);
      setResult({ failure: error instanceof PhotoChangedElsewhere ? 'elsewhere' : error instanceof PictureUnavailable ? 'unavailable' : 'other', error, retry: () => { void run(what, work); } });
    } finally { running.current = false; setStep(null); }
  });
  const current = (): Photo => {
    const source = getCurrentPhoto(photo.id);
    if (!source) throw new PhotoChangedElsewhere();
    return source;
  };

  /** Where the present scan of `source` lies in the picture; null when they cannot be lined up. */
  const lineUp = async (source: Photo, picture: string): Promise<{ match: ScanMatch | null; lost?: boolean }> => {
    setStep('comparing');
    const checker = createDuplicateChecker(1);
    try {
      const match = await checker.match(comparedPicture(source), picture);
      return { match: match && match.similarity >= SHOWN_FROM ? match : null };
    } catch (error) {
      // The worker does not say what was wrong: maybe one of the pictures cannot be read.
      await readPicture(picture);
      try { await readPicture(source.originalUrl); }
      catch (cause) { if (cause instanceof PictureLost) return { match: null, lost: true }; throw cause; }
      console.error('Could not compare two scans.', error);
      return { match: null };
    } finally { checker.dispose(); }
  };
  const showOther = async (source: Photo, picture: string, save: (match: ScanMatch | null, options?: ShowOptions) => Promise<void>): Promise<boolean> => {
    const { match, lost } = await lineUp(source, picture);
    if (lost) { if (!await ask({ about: 'lost', keepsPositions: true })) return false; }
    else if (!match) { if (!await ask({ about: 'apart' })) return false; }
    else {
      const names = (source.faceTags || []).filter(tag => !placePoint(tag, match, 'first')).map(tag => directory.tagLabel(tag, source));
      const rejections = (source.rejectedFaces || []).filter(face => !placePoint(face, match, 'first')).length;
      if ((names.length || rejections) && !await ask({ about: 'unplaced', names: [...new Set(names)], rejections })) return false;
    }
    setStep('saving');
    try { await save(match, lost ? { keepUnreadable: true } : undefined); }
    catch (error) {
      if (!(error instanceof ScanUnreadable)) throw error;
      if (!await ask({ about: 'lost', keepsPositions: false })) return false;
      setStep('saving');
      await save(match, { keepUnreadable: true });
    }
    return true;
  };
  /** Runs `work` with an address the page can show. */
  const withPicture = async <T,>(source: Photo, scanId: string, work: (picture: string) => Promise<T>): Promise<T> => {
    const scan = source.otherScans?.find(({ id }) => id === scanId);
    if (!scan) throw new PhotoChangedElsewhere();
    const picture = await storageService.scanAddress(scan.originalUrl);
    try { return await work(picture); } finally { if (picture !== scan.originalUrl) URL.revokeObjectURL(picture); }
  };

  return {
    /** What it works on, null when nothing. */
    step, action, question, result,
    isRunning: () => running.current,
    clear: () => setResult(null),
    add: (prepare: () => Promise<NewScan>) => run('add', async () => {
      const picture = await prepare(), source = current();
      return showOther(source, picture.dataUrl, (match, options) => changes.add(source, picture, match, options));
    }),
    show: (scanId: string) => run('show', async () => {
      const source = current();
      return withPicture(source, scanId, picture => showOther(source, picture, (match, options) => changes.show(source, scanId, match, options)));
    }),
    separate: (scanId: string) => run('separate', async () => {
      const source = current(), hasPositions = Boolean(source.faceTags?.length || source.rejectedFaces?.length);
      // The present photo keeps every position, so only wrong ones in the new photo have to be asked about.
      const match = hasPositions ? (await withPicture(source, scanId, picture => lineUp(source, picture))).match : null;
      if (hasPositions && !match && !await ask({ about: 'apart' })) return false;
      setStep('saving');
      await changes.separate(source, scanId, match);
      return true;
    }),
    remove: (scanId: string) => run('delete', async () => {
      setStep('saving');
      await changes.remove(current(), scanId);
      return true;
    }),
  };
};
