import React, { useState } from 'react';
import { MessageSquarePlus, MessagesSquare } from 'lucide-react';
import type { Language } from '../types';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import type { FamilySuggestion, SuggestionKind } from '../utils/familySuggestions';
import { translations } from '../utils/translations';
import { FamilySuggestionsDialog, SuggestCorrection } from './lazyDialogs';

interface SuggestProps { family?: FamilySuggestionsApi; kind: SuggestionKind; targetId: string; language: Language; onOpen?: () => void; className: string }
/** For relatives, who cannot change anything themselves. */
export const SuggestButton: React.FC<SuggestProps> = ({ family, kind, targetId, language, onOpen, className }) => {
  const [open, setOpen] = useState(false);
  if (!family?.canSuggest) return null;
  return <>
    <button type="button" onClick={() => { onOpen?.(); setOpen(true); }} className={`inline-flex min-h-[40px] items-center gap-2 px-3 text-sm underline-offset-4 hover:underline ${className}`}>
      <MessageSquarePlus size={16} strokeWidth={1.5} aria-hidden="true" />{translations[language].suggestCorrection}
    </button>
    {open && <SuggestCorrection family={family} kind={kind} targetId={targetId} language={language} onClose={() => setOpen(false)} />}
  </>;
};

/** For editors: opens the suggestions that wait on this page. */
export const FamilySuggestionsButton: React.FC<{ family?: FamilySuggestionsApi; suggestions: FamilySuggestion[]; language: Language }> = ({ family, suggestions, language }) => {
  const [open, setOpen] = useState(false);
  if (!family?.canDecide || !suggestions.length && !open) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} className="flex h-10 shrink-0 items-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink hover:bg-vellum lg:h-9">
      <MessagesSquare size={16} strokeWidth={1.5} className="hidden sm:block" aria-hidden="true" />{translations[language].fromTheFamily} <span className="tabular-nums text-oxblood">({suggestions.length})</span>
    </button>
    {open && <FamilySuggestionsDialog family={family} suggestions={suggestions} language={language} onClose={() => setOpen(false)} />}
  </>;
};
