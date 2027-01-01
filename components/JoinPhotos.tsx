import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Language, Photo } from '../types';
import type { LinedUp } from '../hooks/useLinedUp';
import type { Scan } from '../hooks/useScan';
import { PhotoChangedElsewhere, PictureUnavailable } from '../services/storageService';
import { duplicateTranslations } from '../utils/duplicateTranslations';
import type { DuplicatePair } from '../utils/duplicatePairs';
import { joinQuestions, oldPhoto, preselected, type FaceConflict, type JoinChoices, type JoinField } from '../utils/joinPhotos';
import { formatPartialDate, markUnconfirmed } from '../utils/partialDates';
import type { PeopleDirectory } from '../utils/personDirectory';
import { flipMatch, holds } from '../utils/scanPlacement';
import { translations } from '../utils/translations';
import { FaceCutout } from './FaceCutout';

interface JoinPhotosProps { pair: DuplicatePair; scans: Scan[]; linedUp: LinedUp; language: Language; directory: PeopleDirectory; onBack: () => void; onJoin: (keptId: string, choices: JoinChoices) => Promise<void> }

/** Answers by photo, not by "kept": they stay right when the other scan is chosen. */
interface Answers { fields: Partial<Record<JoinField, string>>; faces: Record<string, string> }
const NO_ANSWERS: Answers = { fields: {}, faces: {} };
const faceKey = ({ keptTagId, removedTagId }: FaceConflict) => JSON.stringify([keptTagId, removedTagId].sort());
const BOTH = 'both';

const option = 'flex min-h-[44px] cursor-pointer items-start gap-3 rounded border border-edge px-3 py-2.5 text-sm has-[:checked]:border-ink sm:min-h-[36px] sm:py-2';
const radio = 'mt-0.5 h-4 w-4 shrink-0 accent-[rgb(var(--rk-action))]';
const quiet = 'min-h-[44px] rounded border border-edge bg-paper px-4 text-sm font-semibold hover:border-ink-soft aria-disabled:opacity-45 sm:min-h-[36px]';
const strong = 'min-h-[44px] rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-45 sm:min-h-[36px]';

/** The last step before two photos become one: which scan is shown, and what the two disagree about. */
export const JoinPhotos: React.FC<JoinPhotosProps> = ({ pair: { first, second, rescan }, scans, linedUp: { match, failed: notCompared, again }, language, directory, onBack, onJoin }) => {
  const d = duplicateTranslations[language], t = translations[language];
  const group = useId(), start = useRef<HTMLDivElement>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<'elsewhere' | 'unavailable' | 'other' | null>(null);
  const sent = useRef<{ keptId: string; choices: JoinChoices } | null>(null);
  useEffect(() => { // the button that led here is gone, and it was at the end
    start.current?.focus({ preventScroll: true });
    start.current?.closest('dialog')?.scrollTo(0, 0);
  }, []);

  const measured = scans.every(({ size, failed }) => size || failed), comparing = match === undefined;
  /** Null while it is not known which scan is larger, or when that cannot be found out: nobody should join with the smaller one by accident. */
  const suggested = () => {
    if (rescan && !second.needsRescan) return second; // it was added for this
    if (Boolean(first.needsRescan) !== Boolean(second.needsRescan)) return first.needsRescan ? second : first;
    const [one, two] = scans.map(({ size, failed }) => !failed && size && size.width * size.height);
    return one && two ? two > one ? second : first : null;
  };
  // Joining began, and only has to be finished: what is shown is decided.
  const begun = first.mergedIds?.includes(second.id) ? first : second.mergedIds?.includes(first.id) ? second : null;
  const chosen = begun ?? (chosenId === null ? suggested() : chosenId === second.id ? second : first), ready = Boolean(chosen) && !comparing;
  const kept = chosen ?? first, removed = kept === first ? second : first;
  const questions = useMemo(() => joinQuestions(kept, removed, !match ? null : kept === first ? match : flipMatch(match)), [kept, removed, match]);
  const preset = useMemo(() => preselected(kept, removed, questions.fields), [kept, removed, questions]);
  const idOf = (side?: 'kept' | 'removed' | 'both') => side === 'both' ? BOTH : side === 'removed' ? removed.id : kept.id;
  const sideOf = (id: string) => id === kept.id ? 'kept' : 'removed';
  const fieldAnswer = (field: JoinField) => answers.fields[field] ?? idOf(preset[field]);
  const faceAnswer = (face: FaceConflict) => answers.faces[faceKey(face)] ?? (oldPhoto(kept, removed) ?? kept).id;

  const join = async () => {
    if (saving || !ready) return;
    // What was answered before a failure still counts, though it may not be asked any more.
    const before = sent.current?.keptId === kept.id ? sent.current.choices : null;
    const choices: JoinChoices = {
      fields: { ...before?.fields, ...Object.fromEntries(questions.fields.map(field => { const answer = fieldAnswer(field); return [field, answer === BOTH ? 'both' : sideOf(answer)]; })) },
      faces: { ...before?.faces, ...Object.fromEntries(questions.faces.map(face => [face.removedTagId, sideOf(faceAnswer(face))])) },
    };
    sent.current = { keptId: kept.id, choices };
    setChosenId(kept.id); setSaving(true); setFailure(null);
    try { await onJoin(kept.id, choices); }
    catch (error) {
      if (error instanceof PhotoChangedElsewhere) { sent.current = null; setAnswers(NO_ANSWERS); setFailure('elsewhere'); }
      else setFailure(error instanceof PictureUnavailable ? 'unavailable' : 'other');
    } finally { setSaving(false); }
  };

  const labels: Record<JoinField, string> = { dateOfPhoto: t.dateTaken, location: t.location, description: t.description, notes: t.internalNotes, series: d.series };
  const valueOf = (photo: Photo, field: JoinField) => field === 'series' ? photo.series?.name : field === 'dateOfPhoto' ? markUnconfirmed(formatPartialDate(photo.dateOfPhoto, language), photo.unconfirmed?.date)
    : field === 'location' ? markUnconfirmed(photo.location || '', photo.unconfirmed?.location) : photo[field];
  const letter = (photo: Photo) => <span aria-hidden="true" className="font-semibold text-ink-soft">{photo === first ? 'A' : 'B'}</span>;
  const tagOf = (photo: Photo, id: string) => photo.faceTags.find(tag => tag.id === id)!;
  const names = [...new Set(questions.unplaced.map(tag => directory.tagLabel(tag, removed)))];
  const keptScan = scans[kept === first ? 0 : 1];

  return <div ref={start} tabIndex={-1} className="space-y-5 outline-none">
    <fieldset role="presentation" disabled={saving} className="min-w-0 space-y-5">
      <fieldset className="min-w-0">
        <legend className="mb-2 font-semibold">{d.whichScan}</legend>
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          {[first, second].map((photo, index) => { const { src, size, failed } = scans[index]; return <label key={photo.id} className="flex cursor-pointer flex-col gap-2 rounded border border-edge p-2 text-sm has-[:checked]:border-ink sm:p-3">
            <img src={src} alt="" className="h-[20dvh] w-full bg-vellum object-contain sm:h-[26dvh]" />
            <span className="flex items-start gap-2">
              <input type="radio" name={`${group}-scan`} checked={photo === chosen} disabled={Boolean(begun)} onChange={() => setChosenId(photo.id)} className={radio} />
              <span className="min-w-0 break-words">{letter(photo)} {photo.fileName}
                <span className={`block tabular-nums ${failed ? 'text-oxblood' : 'text-ink-soft'}`}>{failed ? d.scanFailed : size ? `${size.width} × ${size.height}` : d.loading}</span>
                {rescan && photo === second && <span className="block font-semibold">{d.betterScan}</span>}
                {photo.needsRescan && <span className="block text-oxblood">{t.needsRescan}</span>}
              </span>
            </span>
          </label>; })}
        </div>
        <p className="mt-2 text-sm text-ink-soft">{chosen || !measured ? d.whichScanHelp : d.chooseScan}</p>
      </fieldset>

      {questions.fields.map(field => <fieldset key={field} className="min-w-0">
        <legend className="mb-2 font-semibold">{labels[field]}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {[first, second].map(photo => <label key={photo.id} className={option}>
            <input type="radio" name={`${group}-${field}`} checked={fieldAnswer(field) === photo.id} onChange={() => setAnswers(current => ({ ...current, fields: { ...current.fields, [field]: photo.id } }))} className={radio} />
            {letter(photo)}<span className="max-h-40 min-w-0 flex-1 overflow-y-auto whitespace-pre-line break-words">{valueOf(photo, field)}</span>
          </label>)}
          {(field === 'description' || field === 'notes') && <label className={option}>
            <input type="radio" name={`${group}-${field}`} checked={fieldAnswer(field) === BOTH} onChange={() => setAnswers(current => ({ ...current, fields: { ...current.fields, [field]: BOTH } }))} className={radio} />{d.keepBoth}
          </label>}
        </div>
      </fieldset>)}

      {questions.faces.map(face => {
        const own = tagOf(kept, face.keptTagId), other = tagOf(removed, face.removedTagId), key = faceKey(face);
        return <fieldset key={key} className="min-w-0">
          <legend className="mb-2 font-semibold">{t.whoIsThis}</legend>
          <div className="flex items-start gap-3">
            {keptScan.showsScan && <FaceCutout src={keptScan.src} x={own.x} y={own.y} face={kept.faceRecognition?.faces.find(found => holds(found, own))} side={92} />}
            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
              {[first, second].map(photo => <label key={photo.id} className={option}>
                <input type="radio" name={`${group}-${key}`} checked={faceAnswer(face) === photo.id} onChange={() => setAnswers(current => ({ ...current, faces: { ...current.faces, [key]: photo.id } }))} className={radio} />
                {letter(photo)}<span className="min-w-0 break-words">{directory.tagLabel(photo === kept ? own : other, photo)}</span>
              </label>)}
            </div>
          </div>
          <p className="mt-2 text-sm text-ink-soft">{d.otherPersonStays}</p>
        </fieldset>;
      })}

      {notCompared && <div role="note" className="space-y-2 border-l-[3px] border-oxblood bg-vellum px-4 py-3 text-sm">
        <p className="font-semibold">{d.notCompared}</p>
        <p>{d.notComparedHelp}</p>
        <button type="button" onClick={() => { start.current?.focus({ preventScroll: true }); again(); }} className={quiet}>{d.compareAgain}</button>
      </div>}
      {!comparing && (names.length > 0 || questions.unplacedRejections > 0) && <div role="note" className="space-y-1 border-l-[3px] border-oxblood bg-vellum px-4 py-3 text-sm">
        {!match && !notCompared && <p className="font-semibold">{d.apart}.</p>}
        {names.length > 0 && <p>{d.joinLosesTags(names)}</p>}
        {questions.unplacedRejections > 0 && <p>{d.rejectionsLost(questions.unplacedRejections)}</p>}
      </div>}
    </fieldset>

    <div className="sticky -bottom-5 -mx-5 !-mb-5 space-y-3 border-t border-hairline bg-paper px-5 py-3 sm:-bottom-6 sm:-mx-6 sm:!-mb-6 sm:px-6 sm:py-4">
      {failure && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-4 py-2 text-sm">{failure === 'elsewhere' ? d.joinElsewhere : failure === 'unavailable' ? d.joinUnavailable : d.joinFailed}</p>}
      <p role="status" className="text-sm font-semibold">{saving ? d.joining : comparing ? d.comparing : d.bothKept}</p>
      <div className="flex flex-wrap gap-2 sm:gap-3">
        <button type="button" aria-disabled={saving || !ready || undefined} onClick={() => void join()} className={strong}>{failure === 'other' ? t.treeRetry : d.join}</button>
        <button type="button" aria-disabled={saving || undefined} onClick={() => { if (!saving) onBack(); }} className={quiet}>{d.back}</button>
      </div>
    </div>
  </div>;
};
