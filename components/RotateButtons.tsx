import React, { useId } from 'react';
import { Loader2, RotateCcw, RotateCw } from 'lucide-react';
import type { Language, QuarterTurns } from '../types';
import { translations } from '../utils/translations';

interface RotateButtonsProps {
  language: Language;
  onRotate: (turns: QuarterTurns) => void;
  busy: boolean;
  /** What went wrong the last time. */
  problem?: string;
  disabled?: boolean;
  hint?: string;
}

export const RotateButtons: React.FC<RotateButtonsProps> = ({ language, onRotate, busy, problem, disabled, hint }) => {
  const t = translations[language];
  const labelId = useId();
  const choices: { turns: QuarterTurns; label: string; icon?: React.ReactNode }[] = [
    { turns: 3, label: t.rotateLeft, icon: <RotateCcw size={16} aria-hidden="true" /> },
    { turns: 1, label: t.rotateRight, icon: <RotateCw size={16} aria-hidden="true" /> },
    { turns: 2, label: t.rotate180 },
  ];
  return (
    <div className="space-y-2">
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap items-center gap-2">
        <span id={labelId} className="text-sm font-medium text-slate-200">{t.rotate}</span>
        {choices.map(({ turns, label, icon }) => (
          <button key={turns} type="button" disabled={busy || disabled} onClick={() => onRotate(turns)}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-600 px-3 text-sm font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50">
            {icon}{label}
          </button>
        ))}
      </div>
      {hint && <p className="text-xs text-slate-400">{hint}</p>}
      {busy && <p role="status" className="flex items-center gap-2 text-sm text-sepia-200"><Loader2 size={16} className="animate-spin" aria-hidden="true" />{t.rotating}</p>}
      {problem && !busy && <p role="alert" className="rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm text-red-200">{problem}</p>}
    </div>
  );
};
