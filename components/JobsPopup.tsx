import React, { useEffect, useRef } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { Language } from '../types';
import type { useBackgroundFaceRecognition } from '../hooks/useBackgroundFaceRecognition';
import type { useBackgroundPhotoSimilarity } from '../hooks/useBackgroundPhotoSimilarity';
import type { useDuplicateCheck } from '../hooks/useDuplicateCheck';
import type { usePhotoQueue } from '../hooks/usePhotoQueue';
import { translations } from '../utils/translations';
import { photoSuggestionTranslations } from '../utils/photoSuggestionTranslations';
import { DuplicateCheckSection } from './lazyDialogs';

export interface PhotoSimilarityJob {
  fileName: string;
  status: 'idle' | 'running' | 'complete' | 'failed' | 'cancelled' | 'waiting';
  method: 'visual' | 'ai';
  completed: number;
  total: number;
  skipped: number;
}

// Background AI work (face recognition, photo similarity): sparkles, with a pulsing dot while it runs.
export const JobsButton: React.FC<{ language: Language; onClick: () => void; expanded: boolean; active?: boolean }> = ({ language, onClick, expanded, active = false }) => {
  const t = translations[language];
  const label = active ? `${t.jobs} · ${t.jobsRunning}` : t.jobs;
  return <button type="button" onClick={onClick} title={label} aria-label={t.jobs} aria-description={active ? t.jobsRunning : undefined}
    aria-haspopup="dialog" aria-expanded={expanded} aria-controls={expanded ? 'jobs-popup' : undefined}
    className="relative inline-flex h-11 w-11 items-center justify-center rounded text-ink-soft transition-colors hover:text-ink sm:h-10 sm:w-10">
    <Sparkles size={20} strokeWidth={1.5} aria-hidden="true" />
    {active && <span aria-hidden="true" className="absolute right-2 top-2 h-2 w-2 rounded-full bg-river-ink motion-safe:animate-pulse" />}
  </button>;
};

interface QueueSectionProps {
  language: Language;
  job: ReturnType<typeof usePhotoQueue>;
  waitingForArchive: boolean;
  status: string;
  texts: { title: string; progress: string; help: string; failed: string; pause: string; resume: string };
  children?: React.ReactNode;
}

/** A background job that goes through the photos: how far it is, and a button to pause it. */
export const QueueSection: React.FC<QueueSectionProps> = ({ language, job, waitingForArchive, status, texts, children }) => {
  const t = translations[language];
  return <section aria-label={texts.title} className="space-y-3 rounded-xl border border-slate-700 bg-slate-800/50 p-4 text-xs">
    <h3 className="text-sm font-semibold text-white">{texts.title}</h3>
    <p role="status">{status} · {job.completed}/{job.total}</p>
    <progress aria-label={texts.progress} max={Math.max(1, job.total)} value={job.completed} className="block h-2 w-full accent-amber-600" />
    {job.currentFileName && <p className="break-all text-slate-400">{job.currentFileName}</p>}
    <p className="text-slate-400">{texts.help}</p>
    {job.failed > 0 && <p className="text-amber-200">{t.recognitionFailedPhotos} {job.failed}</p>}
    {job.error && <p role="alert" className="text-amber-200">{texts.failed}</p>}
    {job.total > 0 && <div className="flex flex-wrap items-center gap-3">
      {job.failed > 0 && <button type="button" disabled={waitingForArchive} onClick={job.retry} className="text-amber-200 underline disabled:opacity-50">{t.retryRecognition}</button>}
      <button type="button" disabled={waitingForArchive} onClick={job.paused ? job.resume : job.pause} className="rounded-lg border border-slate-600 px-3 py-1.5 hover:bg-slate-700 disabled:opacity-50">{job.paused ? texts.resume : texts.pause}</button>
    </div>}
    {children}
  </section>;
};

interface JobsPopupProps {
  language: Language;
  recognition: ReturnType<typeof useBackgroundFaceRecognition>;
  similarity: PhotoSimilarityJob | null;
  similarityIndexing: ReturnType<typeof useBackgroundPhotoSimilarity>;
  duplicateCheck: ReturnType<typeof useDuplicateCheck>;
  waitingForArchive: boolean;
  /** The archive is open, but what the jobs saved in it could not be read. */
  searchDataMissing: boolean;
  readingSearchData: boolean;
  onRetrySearchData: () => void;
  onClose: () => void;
}

export const JobsPopup: React.FC<JobsPopupProps> = ({ language, recognition, similarity, similarityIndexing, duplicateCheck, waitingForArchive, searchDataMissing, readingSearchData, onRetrySearchData, onClose }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const t = translations[language];
  const suggestions = photoSuggestionTranslations[language];

  useEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => {
      element.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  const faceStatus = recognition.clearing ? t.recognitionClearing : recognition.paused ? t.recognitionPaused
    : waitingForArchive ? t.recognitionWaiting : recognition.running ? t.recognitionProgress
    : recognition.completed + recognition.failed < recognition.total ? t.recognitionQueued : t.recognitionReady;
  const similarityStatus = !similarity ? ''
    : similarity.status === 'idle' ? suggestions.noReferences
    : similarity.status === 'waiting' ? t.similarityWaiting
    : similarity.status === 'running' ? similarity.method === 'ai' ? suggestions.comparingAi : suggestions.loading
    : similarity.status === 'failed' ? similarity.method === 'ai' ? suggestions.aiFailed : suggestions.failed
    : similarity.status === 'cancelled' ? t.similarityCancelled
    : similarity.method === 'ai' ? suggestions.ai : suggestions.local;
  const indexingStatus = waitingForArchive ? t.recognitionWaiting : similarityIndexing.paused ? t.similarityScanPaused
    : similarityIndexing.running ? t.similarityScanning
    : similarityIndexing.completed + similarityIndexing.failed < similarityIndexing.total ? t.similarityScanQueued
    : similarityIndexing.failed > 0 ? t.similarityScanIncomplete : t.similarityScanReady;

  return <dialog ref={dialog} id="jobs-popup" aria-label={t.jobs}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key !== 'Tab') return;
      const buttons = (event.currentTarget as HTMLDialogElement).querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }}
    onClick={event => { if (event.target === event.currentTarget) {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    } }}
    className="fixed inset-auto right-4 top-[calc(var(--header-height)+8px)] m-0 max-h-[calc(100dvh-6rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto border border-hairline bg-paper p-0 text-ink shadow-float backdrop:bg-[var(--scrim)] sm:right-6 lg:right-8">
    <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-white"><Sparkles size={20} aria-hidden="true" />{t.jobs}</h2>
      <button type="button" onClick={onClose} aria-label={t.close} className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sepia-400"><X size={20} aria-hidden="true" /></button>
    </div>
    <div className="space-y-4 p-5">
      {searchDataMissing && <div role="alert" className="space-y-3 rounded-xl border border-slate-700 bg-slate-800/50 p-4 text-xs text-amber-200">
        <p>{t.searchDataMissing}</p>
        <button type="button" disabled={readingSearchData} onClick={onRetrySearchData} className="underline disabled:opacity-50">{t.retrySearchData}</button>
      </div>}
      <section aria-label={t.backgroundRecognition} className="space-y-3 rounded-xl border border-slate-700 bg-slate-800/50 p-4 text-xs">
        <h3 className="text-sm font-semibold text-white">{t.backgroundRecognition}</h3>
        {recognition.total === 0 && !waitingForArchive ? <p className="text-slate-400">{t.noPhotos}</p> : <>
          <p role="status">{faceStatus} · {recognition.completed}/{recognition.total}</p>
          <progress aria-label={t.recognitionArchiveProgress} max={Math.max(1, recognition.total)} value={recognition.completed} className="block h-2 w-full accent-amber-600" />
          <p className="text-slate-400">{t.recognitionScanHelp}</p>
          {recognition.failed > 0 && <p className="text-amber-200">{t.recognitionFailedPhotos} {recognition.failed}</p>}
          {recognition.error && <p role="alert" className="text-red-200">{t.recognitionFailed}</p>}
          {recognition.total > 0 && <div className="flex flex-wrap items-center gap-3">
            {recognition.failed > 0 && <button type="button" disabled={recognition.clearing || waitingForArchive} onClick={recognition.retry} className="text-amber-200 underline disabled:opacity-50">{t.retryRecognition}</button>}
            <button type="button" disabled={recognition.clearing || waitingForArchive} onClick={recognition.paused ? recognition.resume : recognition.pause} className="rounded-lg border border-slate-600 px-3 py-1.5 hover:bg-slate-700 disabled:opacity-50">{recognition.paused ? t.resumeRecognition : t.pauseRecognition}</button>
          </div>}
        </>}
      </section>
      <QueueSection language={language} job={similarityIndexing} waitingForArchive={waitingForArchive} status={indexingStatus} texts={{
        title: t.photoSimilarity, progress: t.similarityProgress, help: t.similarityScanHelp, failed: t.similarityScanFailed, pause: t.pauseSimilarity, resume: t.resumeSimilarity,
      }}>
        {similarity && <div className="space-y-3 border-t border-slate-700 pt-3">
          <p className="break-all text-slate-400">{similarity.fileName}</p>
          <p role={similarity.status === 'failed' ? 'alert' : 'status'} className={similarity.status === 'failed' ? 'text-red-200' : 'text-slate-300'}>{similarityStatus}</p>
          {similarity.total > 0 && <>
            <p aria-live="polite">{suggestions.progress.replace('{done}', String(similarity.completed)).replace('{total}', String(similarity.total))}</p>
            <progress aria-label={t.similarityComparisonProgress} max={Math.max(1, similarity.total)} value={similarity.completed} className="block h-2 w-full accent-amber-600" />
          </>}
          {Boolean(similarity.skipped) && <p className="text-amber-200">{suggestions.skipped.replace('{count}', String(similarity.skipped))}</p>}
        </div>}
      </QueueSection>
      <DuplicateCheckSection language={language} job={duplicateCheck} waitingForArchive={waitingForArchive} />
    </div>
  </dialog>;
};
