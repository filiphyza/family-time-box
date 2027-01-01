import React, { useState } from 'react';
import { Check, X } from 'lucide-react';
import type { Language } from '../types';
import type { FamilySuggestionsApi, SuggestionTargets } from '../hooks/useFamilySuggestions';
import { documentTitle } from '../hooks/useDocuments';
import { isDateField, TargetGone, type FamilySuggestion, type SuggestionKind } from '../utils/familySuggestions';
import { familySuggestionTranslations } from '../utils/familySuggestionTranslations';
import { formatPartialDate } from '../utils/partialDates';
import { personLabel } from '../utils/people';
import { saveProblem } from '../utils/saveProblem';
import { translations } from '../utils/translations';
import { ConfirmSuggestion } from './ConfirmSuggestion';
import { ModalDialog } from './ModalDialog';
import { UnconfirmedBadge } from './Unconfirmed';

const personName = ({ people, directory }: SuggestionTargets, id: string | undefined) => {
  const person = people?.find(item => item.id === id) ?? directory.index.byId.get(id ?? '');
  return person && personLabel(person);
};

/** What is suggested, in words. */
export const proposedText = ({ field, value, personId }: FamilySuggestion, targets: SuggestionTargets, language: Language) =>
  isDateField(field) ? formatPartialDate(value, language) : field === 'person' ? personName(targets, personId) ?? value : value;

/** Name of what it is about and its present value. `known` is false while it cannot be told whether it still exists. */
export const describeTarget = (kind: SuggestionKind, targetId: string, targets: SuggestionTargets, language: Language, field?: FamilySuggestion['field']) => {
  const { photos, documents, people, directory } = targets;
  const known = Boolean(kind === 'photo' ? photos : kind === 'document' ? documents : people);
  const photo = kind === 'photo' ? photos?.find(item => item.id === targetId) : undefined;
  const document = kind === 'document' ? documents?.find(item => item.id === targetId) : undefined;
  const person = kind === 'person' ? people?.find(item => item.id === targetId) : undefined;
  const item = photo ?? document;
  const present = field === 'date' ? formatPartialDate(photo ? photo.dateOfPhoto : document?.date ?? '', language) : field === 'location' ? item?.location : field === 'description' ? item?.description
    : field === 'person' ? photo && directory.onPhoto(photo).map(directory.label).join(', ') : field === 'name' ? person?.name
    : field === 'birthDate' || field === 'deathDate' ? person?.[field] && formatPartialDate(person[field]!, language) : undefined;
  return { known, exists: Boolean(item ?? person), title: photo ? photo.description || photo.fileName : document ? documentTitle(document) : person ? personLabel(person) : '', present: present || '' };
};

interface ListProps { family: FamilySuggestionsApi; suggestions: FamilySuggestion[]; language: Language; showTarget?: boolean }
/** Suggestions with Confirm and Dismiss. Nothing changes until someone confirms. */
export const FamilySuggestionList: React.FC<ListProps> = ({ family, suggestions, language, showTarget = false }) => {
  const f = familySuggestionTranslations[language], t = translations[language];
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const decide = async ({ id }: FamilySuggestion, status: 'confirmed' | 'dismissed', certain = false) => {
    setBusy(id); setProblem(null);
    try { await family.decide(id, status, certain); }
    catch (error) {
      console.error('Could not decide a suggestion', error);
      setProblem({ id, text: error instanceof TargetGone ? f.goneNow : saveProblem(error, language, f.failed) });
    } finally { setBusy(null); }
  };
  const button = 'flex min-h-[40px] items-center gap-1.5 rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]';
  if (!suggestions.length) return null;
  return <ul aria-label={t.fromTheFamily} className="divide-y divide-hairline border-y border-hairline">
    {suggestions.map(suggestion => {
      const { id, kind, targetId, field, reason, by, byPersonId } = suggestion;
      const { known, exists, title, present } = describeTarget(kind, targetId, family.targets, language, field);
      const value = proposedText(suggestion, family.targets, language), gone = known && !exists, message = field === 'other';
      const confirmLabel = message ? f.done : f.confirm;
      return <li key={id} className="space-y-2 py-3 text-sm text-ink">
        <p className="text-xs text-ink-soft">{f.fields[field]} · {personName(family.targets, byPersonId) ?? by}</p>
        {showTarget && title && <p className="break-words font-semibold">{title}</p>}
        {gone && <p className="italic text-ink-soft">{f.gone}</p>}
        {!message && exists && <p className="line-clamp-4 break-words text-ink-soft">{f.now}: {present || <i>{f.nothing}</i>}</p>}
        <p className="whitespace-pre-line break-words">{!message && <span className="text-ink-soft">{f.suggested}: </span>}{value}{suggestion.unsure && <> <UnconfirmedBadge language={language} compact /></>}</p>
        {reason && <p className="whitespace-pre-line break-words italic text-ink-soft">{reason}</p>}
        {problem?.id === id && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-3 py-2">{problem.text}</p>}
        <div className="flex flex-wrap gap-2">
          {exists && <ConfirmSuggestion label={confirmLabel} name={`${confirmLabel}: ${value}`} unsure={Boolean(suggestion.unsure)} what={value} language={language}
            className={button} icon={<Check size={16} aria-hidden="true" />} disabled={busy !== null} onConfirm={certain => void decide(suggestion, 'confirmed', certain)} />}
          <button type="button" disabled={busy !== null} aria-label={`${f.dismiss}: ${value}`} onClick={() => void decide(suggestion, 'dismissed')} className={button}><X size={16} aria-hidden="true" />{f.dismiss}</button>
        </div>
      </li>;
    })}
  </ul>;
};

/** The same list in a dialog, with the name of what each one is about. */
export const FamilySuggestionsDialog: React.FC<Omit<ListProps, 'showTarget'> & { onClose: () => void }> = ({ onClose, ...list }) => {
  const f = familySuggestionTranslations[list.language];
  return <ModalDialog title={translations[list.language].fromTheFamily} note={f.help} language={list.language} onClose={onClose}>
    <FamilySuggestionList {...list} showTarget />
    {!list.suggestions.length && <p role="status" className="text-sm">{f.empty}</p>}
  </ModalDialog>;
};
