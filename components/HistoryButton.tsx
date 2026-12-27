import React, { useState } from 'react';
import { History } from 'lucide-react';
import type { Language } from '../types';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import { translations } from '../utils/translations';
import { HistoryDialog } from './lazyDialogs';

interface Props { family?: FamilySuggestionsApi; owner: boolean; target: string; language: Language; className?: string }
/** For those who may edit a hosted archive; others have no history. `target`: "photo:<id>", "document:<id>" or "person:<id>". */
export const HistoryButton: React.FC<Props> = ({ family, owner, target, language, className = '' }) => {
  const [open, setOpen] = useState(false);
  if (!family?.canDecide) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} className={`inline-flex min-h-[40px] items-center gap-2 text-sm text-ink-soft underline-offset-4 hover:text-ink hover:underline ${className}`}>
      <History size={16} strokeWidth={1.5} aria-hidden="true" />{translations[language].history}
    </button>
    {open && <HistoryDialog target={target} owner={owner} directory={family.targets.directory} language={language} onClose={() => setOpen(false)} />}
  </>;
};
