import React, { useEffect, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import type { Language, Photo, ScanRef } from '../types';
import type { ScanAction, ScanQuestion, useScanChange } from '../hooks/useScanChange';
import { storageService } from '../services/storageService';
import { duplicateTranslations } from '../utils/duplicateTranslations';
import { EDITABLE } from '../utils/fileDetails';
import { fileDetailsTranslations } from '../utils/fileDetailsTranslations';
import { AppPartError } from '../utils/lazyLoad';
import { translations } from '../utils/translations';
import { ModalDialog } from './ModalDialog';

const quiet = 'min-h-[44px] rounded border border-edge bg-paper px-3 text-sm font-semibold hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]';
const strong = 'min-h-[44px] rounded bg-action px-3 text-sm font-semibold text-on-action hover:bg-action-hover sm:min-h-[36px]';

type Shown = Pick<ScanRef, 'originalUrl' | 'fileName' | 'width' | 'height' | 'needsRescan'>;

const ScanItem: React.FC<React.PropsWithChildren<{ scan: Shown; shown?: boolean; language: Language }>> = ({ scan, shown = false, language, children }) => {
  const d = duplicateTranslations[language];
  const [address, setAddress] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [measured, setMeasured] = useState<{ width: number; height: number }>();
  // The record has the stored address, which a page of a folder archive cannot show.
  useEffect(() => {
    let current = true, made: string | undefined;
    setFailed(false);
    storageService.scanAddress(scan.originalUrl).then(url => {
      if (url !== scan.originalUrl) made = url;
      if (current) setAddress(url); else if (made) URL.revokeObjectURL(made);
    }, () => { if (current) setFailed(true); });
    return () => { current = false; if (made) URL.revokeObjectURL(made); };
  }, [scan.originalUrl]);
  const { width, height } = scan.width ? scan : measured ?? scan;
  return <li className="flex gap-3 text-sm text-ink">
    {address && !failed ? <img src={address} alt={scan.fileName} loading="lazy" decoding="async" onError={() => setFailed(true)} onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setMeasured({ width: naturalWidth, height: naturalHeight })}
      className="h-16 w-16 shrink-0 rounded-print bg-vellum object-cover" />
      : <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-print bg-vellum text-ink-soft"><ImageIcon size={20} strokeWidth={1.5} aria-hidden="true" /></span>}
    <div className="min-w-0 flex-1 space-y-1">
      <p className="break-words font-semibold">{scan.fileName}</p>
      <p className="text-ink-soft"><span className="tabular-nums">{width && height ? `${width} × ${height}` : ''}</span>{shown && <>{width && height ? ' · ' : ''}{d.shownNow}</>}</p>
      {scan.needsRescan && <p className="text-oxblood">{translations[language].needsRescan}</p>}
      {failed && <p className="text-oxblood">{d.scanFailed}</p>}
      {children}
    </div>
  </li>;
};

interface ScansSectionProps { photo: Photo; canChange: boolean; language: Language; onShow: (id: string) => Promise<void>; onSeparate: (id: string) => Promise<void>; onDelete: (id: string) => Promise<void> }

/** The scans of a photo that has more than one. Only the owner changes them. */
export const ScansSection: React.FC<ScansSectionProps> = ({ photo, canChange, language, onShow, onSeparate, onDelete }) => {
  const d = duplicateTranslations[language];
  if (!photo.otherScans?.length) return null;
  // While they cannot be read, the scan may have some.
  const hasDetails = (id: string) => storageService.fileDetailsUnavailable() || EDITABLE.some(field => photo.fileDetails?.[id]?.[field]);
  return <section aria-label={d.scans} className="space-y-3">
    <h4 className="text-sm font-medium text-ink">{d.scans}</h4>
    <ul className="space-y-4">
      <ScanItem key={photo.originalUrl} scan={{ originalUrl: photo.originalUrl, fileName: photo.fileName, needsRescan: photo.needsRescan }} shown language={language} />
      {photo.otherScans.map(scan => <ScanItem key={scan.id} scan={scan} language={language}>
        {canChange && <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" aria-label={`${d.showThis}: ${scan.fileName}`} onClick={() => void onShow(scan.id)} className={quiet}>{d.showThis}</button>
          <button type="button" aria-label={`${d.makeOwn}: ${scan.fileName}`} onClick={() => void onSeparate(scan.id)} className={quiet}>{d.makeOwn}</button>
          <button type="button" aria-label={`${d.deleteScan}: ${scan.fileName}`} onClick={() => { if (window.confirm(d.deleteScanConfirm(scan.fileName, hasDetails(scan.id) ? fileDetailsTranslations[language].fields : undefined))) void onDelete(scan.id); }} className={`${quiet} text-oxblood`}>{d.deleteScan}</button>
        </div>}
      </ScanItem>)}
    </ul>
  </section>;
};

/** What the scan change is doing, or how it went. `onRetry` starts it once more, if nothing else is running. */
export const ScanProgress: React.FC<{ change: ReturnType<typeof useScanChange>; language: Language; onRetry: (retry: () => Promise<void>) => void }> = ({ change: { step, action, question, result }, language, onRetry }) => {
  const d = duplicateTranslations[language], t = translations[language];
  if (question) return null; // it waits for the owner
  if (step) return <p role="status" className="text-sm text-ink-soft">{step === 'comparing' ? d.comparing : action === 'add' ? t.replacingOriginal : d.saving}</p>;
  if (!result) return null;
  if (!('failure' in result)) return <>
    <p role="status" className="border-l-[3px] border-poplar bg-vellum px-4 py-2 text-sm text-ink">{done(action, language)}{result.hasTags && ` ${d.checkTags}`}</p>
    {result.portraitStays && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-4 py-2 text-sm text-ink">{d.portraitStays}</p>}
  </>;
  const { failure, error, retry } = result;
  return <div role="alert" className="space-y-2 border-l-[3px] border-oxblood bg-vellum px-4 py-3 text-sm text-ink">
    <p>{error instanceof AppPartError ? `${t.partFailed} ${t.partFailedHelp}` : failure === 'elsewhere' ? d.scanElsewhere : failure === 'unavailable' ? d.unavailable : action === 'add' ? t.replaceOriginalFailed : d.scanChangeFailed}</p>
    {failure === 'other' && <button type="button" onClick={() => onRetry(retry)} className={quiet}>{t.treeRetry}</button>}
  </div>;
};
const done = (action: ScanAction, language: Language) => action === 'add' ? translations[language].replaceOriginalSuccess : duplicateTranslations[language].scanDone[action];

/** Asks the owner before another scan is shown. Cancel, Escape and Close change nothing. */
export const ScanQuestionDialog: React.FC<{ question: ScanQuestion; language: Language; onAnswer: (goOn: boolean) => void }> = ({ question, language, onAnswer }) => {
  const d = duplicateTranslations[language];
  const [title, goOn] = question.about === 'apart' ? [d.apart, d.keepPositions] : question.about === 'places' ? question.uncertain ? [d.uncertain, d.goOn] : [d.scanLoses, d.showAnyway] : [d.presentLost, d.goOn];
  return <ModalDialog title={title} language={language} onClose={() => onAnswer(false)}>
    <div className="space-y-3 text-sm">
      {question.about === 'apart' && <p>{d.apartHelp}</p>}
      {question.about === 'places' && <>
        {question.uncertain && <p>{d.uncertainHelp}</p>}
        {question.names.length > 0 && <p>{d.scanLosesTags(question.names)}</p>}
        {question.rejections > 0 && <p>{d.rejectionsLost(question.rejections)}</p>}
        <p>{d.scanLosesHelp}</p>
      </>}
      {question.about === 'lost' && <p>{d.presentLostHelp}{question.keepsPositions && ` ${d.positionsStay}`}</p>}
    </div>
    <div className="flex flex-wrap gap-3">
      <button type="button" onClick={() => onAnswer(true)} className={strong}>{goOn}</button>
      <button type="button" autoFocus onClick={() => onAnswer(false)} className={quiet}>{translations[language].treeCancel}</button>
    </div>
  </ModalDialog>;
};
