import React from 'react';
import { X } from 'lucide-react';
import type { Correspondent, Language } from '../types';
import { translations } from '../utils/translations';
import { documentTranslations } from '../utils/documentTranslations';
import { knownPerson, resolveCorrespondent, type PeopleDirectory } from '../utils/personDirectory';
import { PersonPicker } from './PersonPicker';
import { UnconfirmedBadge } from './Unconfirmed';

interface CorrespondentFieldProps {
  label: string;
  value: Correspondent[];
  onChange: (change: (value: Correspondent[]) => Correspondent[]) => void;
  directory: PeopleDirectory;
  language: Language;
}

/** Authors or recipients: any number of people from the archive's list, or new names. */
export const CorrespondentField: React.FC<CorrespondentFieldProps> = ({ label, value, onChange, directory, language }) => {
  const t = translations[language];
  const d = documentTranslations[language];
  const keyOf = (entry: Correspondent) => resolveCorrespondent(entry, directory.index).key;
  return (
    <div role="group" aria-label={label} className="space-y-2">
      <p className="text-xs font-bold uppercase tracking-wider text-sepia">{label}</p>
      {value.length > 0 && <div className="flex flex-wrap gap-2">
        {value.map(entry => {
          const key = keyOf(entry), name = directory.label(resolveCorrespondent(entry, directory.index)), unsure = Boolean(entry.unconfirmed);
          return (
            <span key={key} className={`flex flex-wrap items-center gap-1 rounded px-2 py-1 text-xs text-ink ${unsure ? 'border border-dashed border-oxblood bg-paper' : 'bg-hairline'}`}>
              <span>{name}</span>
              <button type="button" aria-pressed={unsure} aria-label={`${t.unconfirmed}: ${name}`} title={unsure ? t.markConfirmed : t.markUnconfirmed}
                onClick={() => onChange(current => current.map(item => keyOf(item) === key ? { ...item, unconfirmed: unsure ? undefined : true } : item))}
                className={unsure ? '' : 'flex h-5 w-5 items-center justify-center rounded-full border border-edge font-semibold text-ink-soft hover:border-oxblood hover:text-oxblood'}>
                {unsure ? <UnconfirmedBadge language={language} /> : '?'}
              </button>
              <button type="button" aria-label={`${d.remove}: ${name}`} onClick={() => onChange(current => current.filter(item => keyOf(item) !== key))} className="hover:text-oxblood"><X size={12} /></button>
            </span>
          );
        })}
      </div>}
      <PersonPicker multiple people={directory.people} excludedKeys={value.map(keyOf)} language={language} label={label} submitLabel={d.addPerson}
        addedText={d.alreadyAdded} allAddedText={d.allAdded}
        onSelect={choice => {
          const person = knownPerson(directory, choice);
          if (person.name) onChange(current => current.some(item => keyOf(item) === keyOf(person)) ? current : [...current, person]);
        }} />
    </div>
  );
};
