import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { FamilyTreeData, FamilyTreeSuggestion, Language, Photo } from '../types';
import { describeTreeSuggestion, treeSuggestionProblem } from '../utils/treeSuggestions';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';
import { translations } from '../utils/translations';
import { AiSuggestionBadge } from './AiSuggestionBadge';

interface Props {
  tree: FamilyTreeData;
  suggestions: FamilyTreeSuggestion[];
  photos: Photo[];
  language: Language;
  onSuggestion: (suggestion: FamilyTreeSuggestion, confirm: boolean) => Promise<void>;
  onClose: () => void;
}

/** Review list for pending family-tree suggestions. Nothing reaches the tree without Confirm. */
export const TreeSuggestionsDialog: React.FC<Props> = ({ tree, suggestions, photos, language, onSuggestion, onClose }) => {
  const ai = aiSuggestionTranslations[language];
  const t = translations[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);

  const act = async (suggestion: FamilyTreeSuggestion, confirm: boolean) => {
    setBusyId(suggestion.id);
    setError(null);
    try { await onSuggestion(suggestion, confirm); }
    catch { setError(ai.treeSuggestionSaveFailed); }
    finally { setBusyId(null); }
  };
  const fileName = (id: string) => photos.find(photo => photo.id === id)?.fileName;

  return (
    <dialog ref={dialog} className="ft-dialog ft-suggestions" aria-labelledby="tree-suggestions-title" onCancel={event => { event.preventDefault(); if (!busyId) onClose(); }}>
      <div className="ft-dialog-header"><h2 id="tree-suggestions-title">{ai.treeSuggestionsTitle}</h2><button type="button" onClick={onClose} disabled={!!busyId} aria-label={t.close}><X size={20} /></button></div>
      <p>{ai.treeSuggestionsHelp}</p>
      {!suggestions.length && <p role="status">{ai.treeSuggestionsEmpty}</p>}
      <ul className="ft-suggestion-list">
        {suggestions.map(suggestion => {
          const { title, facts } = describeTreeSuggestion(tree, suggestion, language);
          const problem = treeSuggestionProblem(tree, suggestion);
          const sources = (suggestion.sourcePhotoIds || []).map(fileName).filter(Boolean);
          return (
            <li key={suggestion.id} className="ft-suggestion" data-testid="tree-suggestion">
              <div className="ft-suggestion-head"><AiSuggestionBadge language={language} compact />{suggestion.suggestedBy && <span className="ft-suggestion-by">{ai.suggestedBy}: {suggestion.suggestedBy}</span>}</div>
              <p className="ft-suggestion-title">{title}</p>
              {facts.length > 0 && <p className="ft-suggestion-facts">{facts.join(' · ')}</p>}
              {suggestion.reason && <p className="ft-suggestion-reason">{ai.why}: {suggestion.reason}</p>}
              {sources.length > 0 && <p className="ft-suggestion-reason">{ai.sourcePhotos}: {sources.join(', ')}</p>}
              {problem && <p role="alert" className="ft-error">{ai.treeSuggestionConflict} {t.treeErrors[problem as keyof typeof t.treeErrors] || t.treeInvalidRelation}</p>}
              <div className="ft-suggestion-actions">
                <button type="button" className="ft-suggestion-confirm" disabled={!!busyId || !!problem} onClick={() => act(suggestion, true)} aria-label={`${ai.confirm}: ${title}`}>{ai.confirm}</button>
                <button type="button" disabled={!!busyId} onClick={() => act(suggestion, false)} aria-label={`${ai.dismiss}: ${title}`}>{ai.dismiss}</button>
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="ft-error">{error}</p>}
      {busyId && <p role="status">{t.treeSaving}</p>}
    </dialog>
  );
};
