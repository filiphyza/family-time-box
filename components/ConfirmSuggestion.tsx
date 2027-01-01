import React from 'react';
import type { Language } from '../types';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';

interface Props {
  /** The button of a suggestion without doubt, and its full name. */
  label: string;
  name: string;
  unsure: boolean; // whoever suggested it was not sure
  what: string; // what it is about, for the names of the two buttons of an unsure one
  language: Language;
  className?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  onConfirm: (certain: boolean) => void;
}

/** The way to accept a suggestion. An unsure one has two: it stays unconfirmed, or the family knows that it is right. */
export const ConfirmSuggestion: React.FC<Props> = ({ label, name, unsure, what, language, className, icon, disabled, onConfirm }) => {
  const ai = aiSuggestionTranslations[language];
  const button = (text: string, fullName: string, certain: boolean) =>
    <button type="button" disabled={disabled} aria-label={fullName} onClick={() => onConfirm(certain)} className={className}>{icon}{text}</button>;
  return unsure ? <>{button(ai.confirmUnsure, `${ai.confirmUnsure}: ${what}`, false)}{button(ai.certain, `${ai.certain}: ${what}`, true)}</> : button(label, name, true);
};
