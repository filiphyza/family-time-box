import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Language, Photo, ScanMatch } from '../types';
import { pairKey, type DuplicatePair } from '../utils/duplicatePairs';
import { duplicateTranslations } from '../utils/duplicateTranslations';
import { formatPartialDate, markUnconfirmed } from '../utils/partialDates';
import type { Point } from '../utils/restoredFrame';
import { faceSpots, placePoint, type FaceBox } from '../utils/scanPlacement';
import { translations } from '../utils/translations';
import type { JoinChoices } from '../utils/joinPhotos';
import type { PeopleDirectory } from '../utils/personDirectory';
import { holdUnsent, trackWork } from '../utils/unsavedWork';
import { useLinedUp } from '../hooks/useLinedUp';
import { useScan, type Scan } from '../hooks/useScan';
import { PHONE_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { FaceCutout } from './FaceCutout';
import { JoinPhotos, type JoinDraft } from './JoinPhotos';
import { ModalDialog } from './ModalDialog';
import { PhotoStage, type MoveStage } from './PhotoStage';

interface DuplicatesDialogProps {
  pairs: DuplicatePair[]; // that wait for a decision, in this order
  only?: ReadonlySet<string>; // just the pairs with one of these photos
  canJoin: boolean;
  owner?: boolean; // is not told that only the owner can join
  /** The pairs are still being loaded, or could not be. */
  state?: 'loading' | 'unread';
  language: Language;
  directory: PeopleDirectory;
  /** A pair came on screen: others may have changed it since the archive was loaded. */
  onShow?: (pair: DuplicatePair) => void;
  onSeparate: (pair: DuplicatePair) => Promise<void>;
  onJoin: (pair: DuplicatePair, keptId: string, choices: JoinChoices) => Promise<void>;
  onClose: () => void;
}

const LETTER = 'before:pointer-events-none before:absolute before:left-2 before:top-2 before:z-10 before:flex before:h-6 before:w-6 before:items-center before:justify-center before:rounded before:bg-paper before:text-xs before:font-semibold before:text-ink';
const quiet = 'min-h-[44px] rounded border border-edge bg-paper px-3 text-sm font-semibold sm:px-4 hover:border-ink-soft disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:opacity-45 sm:min-h-[36px]';
const strong = 'min-h-[44px] rounded bg-action px-3 text-sm font-semibold sm:px-4 text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:opacity-45 sm:min-h-[36px]';

const Details: React.FC<{ photo: Photo; scan: Scan; betterScan: boolean; language: Language }> = ({ photo, scan, betterScan, language }) => {
  const d = duplicateTranslations[language];
  const date = photo.dateOfPhoto ? markUnconfirmed(formatPartialDate(photo.dateOfPhoto, language), photo.unconfirmed?.date) : d.noDate;
  const place = markUnconfirmed(photo.location?.trim() || '', photo.unconfirmed?.location);
  return <div className="min-w-0 break-words text-sm text-ink">
    {betterScan && <p className="font-semibold">{d.betterScan}</p>}
    {/* First: on a phone a long place may reach below the buttons. */}
    {scan.failed ? <p className="text-oxblood">{d.scanFailed}</p>
      : <p className="tabular-nums text-ink-soft">{scan.size ? `${scan.size.width} × ${scan.size.height}` : d.loading}</p>}
    <p className="font-semibold">{[date, place].filter(Boolean).join(' · ')}</p>
    <p>{d.people(photo.people?.length ?? 0)}</p>
  </div>;
};

/** Both steps use the same pictures, so a download goes on from one to the other. */
const Scans: React.FC<{ pair: DuplicatePair; children: (scans: Scan[]) => React.ReactNode }> = ({ pair: { first, second }, children }) => <>{children([useScan(first), useScan(second)])}</>;

const Comparison: React.FC<{ pair: DuplicatePair; scans: Scan[]; match: ScanMatch | null; language: Language }> = ({ pair: { first, second, rescan }, scans, match, language }) => {
  const d = duplicateTranslations[language];
  const side = useMediaQuery(PHONE_QUERY) ? 50 : 72;
  const moves = [useRef<MoveStage | null>(null), useRef<MoveStage | null>(null)];
  const spots = useMemo(() => match ? faceSpots(first.faceRecognition?.faces ?? [], second.faceRecognition?.faces ?? [], match) : [], [first.faceRecognition, second.faceRecognition, match]);
  /** The other picture follows, to the same spot of the print if that is known. */
  const follow = (index: number) => (zoom: number, middle: Point, animate: boolean) =>
    moves[1 - index].current?.(zoom, match && placePoint(middle, match, index ? 'second' : 'first'), animate);
  // On a phone the pictures are one above the other, and what belongs to them follows.
  return <div className="grid grid-cols-2 gap-x-4 gap-y-3">
    {[first, second].map((photo, index) => <PhotoStage key={index} src={scans[index].src} alt={photo.description || photo.fileName} language={language} fill
      className={`col-span-2 h-[25dvh] w-full bg-vellum sm:col-span-1 sm:h-[42dvh] ${LETTER} ${index ? "order-2 before:content-['B']" : "order-1 before:content-['A']"}`} moveRef={moves[index]} onMoved={follow(index)}
      tools={index ? undefined : zoom => <div className="order-3 col-span-2 -my-1 flex items-center justify-center gap-1 empty:hidden">{zoom}</div>} />)}
    {spots.length > 0 && scans.map(({ src, showsScan }, index) => <div key={index} role="img" aria-label={d.facesOf('AB'[index])} className={`col-span-2 flex gap-1.5 sm:col-span-1 ${index ? 'order-5' : 'order-4'}`}>
      {spots.map((spot, position) => {
        const face: FaceBox = index ? spot.second : spot.first;
        return showsScan ? <FaceCutout key={position} src={src} x={face.x + face.width / 2} y={face.y + face.height / 2} face={face} side={side} /> : <span key={position} className="rounded border border-edge bg-vellum" style={{ width: side, height: side }} />;
      })}
    </div>)}
    {[first, second].map((photo, index) => <div key={index} className="order-6"><Details photo={photo} scan={scans[index]} betterScan={Boolean(rescan && index)} language={language} /></div>)}
  </div>;
};

/** A decision that is being saved, or waits for the ones before it. */
interface Job { pair: DuplicatePair; joins: boolean }
/** One that could not be saved. `draft`: what was chosen for joining. */
interface Returned { error: unknown; draft?: JoinDraft }
const without = <T,>(map: ReadonlyMap<string, T>, key: string) => new Map([...map].filter(([item]) => item !== key));
const withOne = <T,>(map: ReadonlyMap<string, T>, key: string, value: T) => new Map([...map]).set(key, value);

/** Shows the photos that may be the same print, one pair at a time. Each decision is saved in the background, one after the other. */
export const DuplicatesDialog: React.FC<DuplicatesDialogProps> = ({ pairs, only, canJoin, owner = false, state, language, directory, onShow, onSeparate, onJoin, onClose }) => {
  const d = duplicateTranslations[language];
  const noteId = useId();
  const [passed, setPassed] = useState<ReadonlySet<string>>(new Set()); // left for later
  const [jobs, setJobs] = useState<ReadonlyMap<string, Job>>(new Map()); // by pairKey, like the others
  const [returned, setReturned] = useState<ReadonlyMap<string, Returned>>(new Map());
  const started = useRef(new Set<string>()), queue = useRef(Promise.resolve());
  const [lastStep, setLastStep] = useState<ReadonlySet<string>>(new Set()); // the pairs that are about to be joined
  const save = useRef({ onJoin, onSeparate });
  save.current = { onJoin, onSeparate }; // a decision can wait for a while, and is then saved by what the page has by that time
  const same = useRef<HTMLButtonElement>(null);
  const wanted = only ? pairs.filter(({ first, second }) => only.has(first.id) || only.has(second.id)) : pairs;
  const all = wanted.filter(pair => !jobs.has(pairKey(pair)));
  const waiting = all.filter(pair => !passed.has(pairKey(pair)));
  // A photo that is being joined may soon be another one, or have other details.
  const busyIds = new Set([...jobs.values()].flatMap(({ pair: { first, second } }) => [first.id, second.id]));
  const ready = waiting.filter(({ first, second }) => !busyIds.has(first.id) && !busyIds.has(second.id));
  // The background check may find a better match meanwhile: the pair on screen stays until it is decided.
  const shown = useRef<string>();
  const pair = ready.find(item => pairKey(item) === shown.current) ?? ready.find(item => returned.has(pairKey(item))) ?? ready[0];
  const key = pair && pairKey(pair);
  shown.current = key;
  const linedUp = useLinedUp(pair), match = linedUp.match ?? null;
  useEffect(() => { if (pair) onShow?.(pair); }, [key]);

  const joining = key !== undefined && lastStep.has(key), away = useRef(false);
  // The button that had the focus is gone.
  useEffect(() => { if (away.current && pair && !joining) same.current?.focus(); away.current = joining || !pair; }, [key, joining]);

  const decide = (joins: boolean, work: () => Promise<void>, draft?: JoinDraft) => {
    if (!pair || key === undefined || started.current.has(key)) return;
    started.current.add(key);
    setJobs(current => withOne(current, key, { pair, joins }));
    setReturned(current => without(current, key));
    const release = holdUnsent(); // leaving the page would lose what waits here
    void trackWork(() => queue.current = queue.current.then(async () => {
      try { await work(); }
      catch (error) {
        console.error(joins ? 'Could not join two photos.' : 'Could not save that two photos are separate shots.', error);
        setReturned(current => withOne(current, key, { error, draft }));
      }
      release();
      started.current.delete(key);
      setJobs(current => without(current, key));
    }));
  };
  const join = (keptId: string, choices: JoinChoices, draft: JoinDraft) => { const decided = { ...pair, match }; decide(true, () => save.current.onJoin(decided, keptId, choices), draft); };
  const separate = () => decide(false, () => save.current.onSeparate(pair));
  const later = () => setPassed(current => new Set([...current, key]));
  const back = () => setLastStep(current => new Set([...current].filter(item => item !== key)));

  const left = all.length - waiting.length, joins = [...jobs.values()].filter(job => job.joins).length;
  const failure = key === undefined ? undefined : returned.get(key), othersFailed = ready.filter(item => pairKey(item) !== key && returned.has(pairKey(item))).length;
  const alert = failure ? d.saveFailed : othersFailed ? d.pairsFailed(othersFailed) : null;
  // The second click of a double click would be about the next pair, which nobody has seen yet.
  const once = (act: () => void) => (event: React.MouseEvent) => { if (event.detail < 2) act(); };

  return <ModalDialog title={joining ? d.joinTitle : d.title} note={pair && <>
    <span role="status" className="tabular-nums">{d.position(left + 1, all.length)}</span><span role="status">{joins > 0 && ` · ${d.joiningPairs(joins)}`}</span>
  </>} language={language} busy={jobs.size > 0} wide={Boolean(pair)} onClose={onClose}>
    {pair ? <Scans key={key} pair={pair}>{scans => joining ? <JoinPhotos pair={pair} scans={scans} linedUp={linedUp} language={language} directory={directory} returned={failure?.draft && { error: failure.error, draft: failure.draft }} onBack={back} onJoin={join} /> : <>
      <Comparison pair={pair} scans={scans} match={match} language={language} />
      <div className="sticky -bottom-5 -mx-5 !-mb-5 space-y-3 border-t border-hairline bg-paper px-5 py-3 sm:-bottom-6 sm:-mx-6 sm:!-mb-6 sm:px-6 sm:py-4">
        {alert && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-4 py-2 text-sm">{alert}</p>}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <button ref={same} type="button" disabled={!canJoin} aria-describedby={owner ? undefined : noteId} onClick={once(() => setLastStep(current => new Set([...current, key])))} className={strong}>{d.same}</button>
          <button type="button" onClick={once(separate)} className={quiet}>{d.separate}</button>
          <button type="button" onClick={once(later)} className={quiet}>{d.later}</button>
          {!canJoin && !owner && <p id={noteId} className="text-sm text-ink-soft">{d.ownerJoins}</p>}
        </div>
      </div>
    </>}</Scans> : jobs.size ? <p role="status">{joins ? `${d.joiningPairs(joins)} ${d.joiningHelp}` : d.saving}</p> : <>
      <p role="status">{state === 'loading' ? d.loading : state === 'unread' ? d.unread : left ? d.leftForLater(left) : d.none}</p>
      <button type="button" autoFocus onClick={onClose} className={quiet}>{translations[language].close}</button>
    </>}
  </ModalDialog>;
};
