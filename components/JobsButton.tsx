import React from 'react';
import { Sparkles } from 'lucide-react';
import type { Language } from '../types';
import { translations } from '../utils/translations';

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
