import React from 'react';
import type { Language } from '../types';
import type { useDuplicateCheck } from '../hooks/useDuplicateCheck';
import { duplicateTranslations } from '../utils/duplicateTranslations';
import { translations } from '../utils/translations';
import { QueueSection } from './JobsPopup';

interface DuplicateCheckSectionProps {
  language: Language;
  job: ReturnType<typeof useDuplicateCheck>;
  waitingForArchive: boolean;
}

export const DuplicateCheckSection: React.FC<DuplicateCheckSectionProps> = ({ language, job, waitingForArchive }) => {
  const d = duplicateTranslations[language];
  const status = waitingForArchive ? translations[language].recognitionWaiting : job.paused ? d.jobPaused
    : job.running ? job.step ? d.jobComparing : d.jobReading
    : job.completed + job.failed < job.total ? d.jobQueued
    : job.failed > 0 ? d.jobIncomplete : d.jobReady;
  return <QueueSection language={language} job={job} waitingForArchive={waitingForArchive} status={status} texts={{
    title: d.jobTitle, progress: d.jobProgress, help: d.jobHelp, failed: d.jobFailed, pause: d.jobPause, resume: d.jobResume,
  }} />;
};
