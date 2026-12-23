import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { FamilyTreeData, FamilyTreeSuggestion, Language, Photo } from '../types';
import { describeTreeSuggestion, projectTree, suggestionBranch, suggestionNeeds, treeSuggestionProblem, treeSuggestionsProblem, withNeeds } from '../utils/treeSuggestions';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';
import { translations } from '../utils/translations';
import { AiSuggestionBadge } from './AiSuggestionBadge';
import { saveRefusal } from '../utils/familyTree';

interface Props {
  tree: FamilyTreeData;
  suggestions: FamilyTreeSuggestion[];
  photos: Photo[];
  language: Language;
  onSuggestion: (suggestions: FamilyTreeSuggestion[], confirm: boolean) => Promise<void>;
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

  // A suggestion that builds on another is listed right under it, indented.
  const rows = useMemo(() => {
    const projected = projectTree(tree, suggestions);
    const listed = new Set<string>();
    const ordered: { suggestion: FamilyTreeSuggestion; depth: number }[] = [];
    const list = (suggestion: FamilyTreeSuggestion, depth: number) => {
      if (listed.has(suggestion.id)) return;
      listed.add(suggestion.id);
      ordered.push({ suggestion, depth });
      for (const other of suggestions) if (suggestionNeeds(other, suggestions).some(need => need.id === suggestion.id)) list(other, depth + 1);
    };
    for (const suggestion of suggestions) if (!suggestionNeeds(suggestion, suggestions).length) list(suggestion, 0);
    for (const suggestion of suggestions) list(suggestion, 0);
    return ordered.map(({ suggestion, depth }) => {
      const needs = suggestionNeeds(suggestion, suggestions);
      const branch = suggestionBranch(suggestion, suggestions);
      const together = withNeeds(branch, suggestions);
      return {
        suggestion, depth, branch, together,
        ...describeTreeSuggestion(tree, suggestion, language, projected),
        waitsFor: needs.map(need => describeTreeSuggestion(tree, need, language, projected).title),
        problem: needs.length ? null : treeSuggestionProblem(tree, suggestion),
        branchProblem: !needs.length && branch.length > 1 ? treeSuggestionsProblem(tree, together) : null,
      };
    });
  }, [tree, suggestions, language]);

  const act = async (suggestion: FamilyTreeSuggestion, chosen: FamilyTreeSuggestion[], confirm: boolean) => {
    setBusyId(suggestion.id);
    setError(null);
    try { await onSuggestion(chosen, confirm); }
    catch (cause) { const refusal = saveRefusal(cause); setError(refusal ? t.treeErrors[refusal] : ai.treeSuggestionSaveFailed); }
    finally { setBusyId(null); }
  };
  const problemText = (problem: string) => t.treeErrors[problem as keyof typeof t.treeErrors] || t.treeInvalidRelation;
  const fileName = (id: string) => photos.find(photo => photo.id === id)?.fileName;

  return (
    <dialog ref={dialog} className="ft-dialog ft-suggestions" aria-labelledby="tree-suggestions-title" onCancel={event => { event.preventDefault(); if (!busyId) onClose(); }}>
      <div className="ft-dialog-header"><h2 id="tree-suggestions-title">{ai.treeSuggestionsTitle}</h2><button type="button" onClick={onClose} disabled={!!busyId} aria-label={t.close}><X size={20} /></button></div>
      <p>{ai.treeSuggestionsHelp}</p>
      {!suggestions.length && <p role="status">{ai.treeSuggestionsEmpty}</p>}
      <ul className="ft-suggestion-list">
        {rows.map(({ suggestion, depth, title, facts, problem, branchProblem, waitsFor, branch, together }) => {
          const hasBranch = branch.length > 1;
          const dismissLabel = hasBranch ? ai.dismissBranch.replace('{count}', String(branch.length)) : ai.dismiss;
          const confirmAllLabel = ai.confirmBranch.replace('{count}', String(together.length));
          const sources = (suggestion.sourcePhotoIds || []).map(fileName).filter(Boolean);
          return (
            <li key={suggestion.id} className="ft-suggestion" data-testid="tree-suggestion" style={depth ? { marginLeft: Math.min(depth, 4) * 16 } : undefined}>
              <div className="ft-suggestion-head"><AiSuggestionBadge language={language} compact />{suggestion.suggestedBy && <span className="ft-suggestion-by">{ai.suggestedBy}: {suggestion.suggestedBy}</span>}</div>
              <p className="ft-suggestion-title">{title}</p>
              {facts.length > 0 && <p className="ft-suggestion-facts">{facts.join(' · ')}</p>}
              {suggestion.reason && <p className="ft-suggestion-reason">{ai.why}: {suggestion.reason}</p>}
              {sources.length > 0 && <p className="ft-suggestion-reason">{ai.sourcePhotos}: {sources.join(', ')}</p>}
              {problem && <p role="alert" className="ft-error">{ai.treeSuggestionConflict} {problemText(problem)}</p>}
              {waitsFor.length > 0 && <p className="ft-suggestion-reason">{ai.treeSuggestionWaits} {waitsFor.join(' · ')}</p>}
              {hasBranch && !waitsFor.length && <p className="ft-suggestion-reason">{ai.treeSuggestionBranch.replace('{count}', String(branch.length - 1))}</p>}
              {!problem && branchProblem && <p role="alert" className="ft-error">{ai.treeSuggestionBranchConflict} {problemText(branchProblem)}</p>}
              <div className="ft-suggestion-actions">
                {hasBranch && !waitsFor.length && <button type="button" className="ft-suggestion-confirm" disabled={!!busyId || !!problem || !!branchProblem} onClick={() => act(suggestion, together, true)} aria-label={`${confirmAllLabel}: ${title}`}>{confirmAllLabel}</button>}
                {!waitsFor.length && <button type="button" className={hasBranch ? undefined : 'ft-suggestion-confirm'} disabled={!!busyId || !!problem} onClick={() => act(suggestion, [suggestion], true)} aria-label={`${ai.confirm}: ${title}`}>{ai.confirm}</button>}
                <button type="button" disabled={!!busyId} onClick={() => act(suggestion, branch, false)} aria-label={`${dismissLabel}: ${title}`}>{dismissLabel}</button>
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
