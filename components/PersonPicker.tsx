import React, { useEffect, useId, useRef, useState } from 'react';
import { UserPlus } from 'lucide-react';
import type { Language } from '../types';
import { translations } from '../utils/translations';
import { normalizePersonName, personNameKey } from '../utils/people';
import type { PersonChoice, PersonRef } from '../utils/personDirectory';
import { searchMatcher } from '../utils/textSearch';
import { useUnsavedInput } from '../hooks/useUnsavedInput';

/** `createNew`: a new person even though the name is already in the family tree. */
export type PickedPerson = PersonChoice & { createNew?: boolean };

interface PersonPickerProps {
  people: PersonRef[]; // in the order to offer them
  excludedKeys?: string[]; // person keys
  treeOnly?: boolean; // only people in the family tree, and nobody new
  allowNamesake?: boolean; // offer a new person with a name that is already in the family tree
  language: Language;
  onSelect: (person: PickedPerson) => void;
  label?: string;
  submitLabel?: string;
  autoFocus?: boolean;
  offered?: { name: string }; // a new one opens the list with it; it goes when the list is closed, and a typed name comes back
  direction?: 'up' | 'down' | 'inline'; // inline: the list takes its own space and shrinks to what is left
  multiple?: boolean; // the list stays open after a choice, to pick several people in a row
  addedText?: string; // shown when the typed person is already chosen
  allAddedText?: string; // shown when nobody is left to choose
}

export const PersonPicker: React.FC<PersonPickerProps> = ({ people: everyone, treeOnly = false, excludedKeys = [], allowNamesake = false, language, onSelect, label, submitLabel, autoFocus = false, offered, direction = 'down', multiple = false, addedText, allAddedText }) => {
  const t = translations[language];
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const typed = useRef<string>(); // what the offered name stands in for; undefined: the name was typed
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const people = treeOnly ? everyone.filter(person => person.personId) : everyone;
  const name = normalizePersonName(query);
  const key = personNameKey(name);
  useUnsavedInput(Boolean(typed.current ?? name));
  // A bare name shared by people in the tree is no choice: one of those people has to be picked.
  const treeNames = new Set(people.filter(person => person.personId).map(person => personNameKey(person.name)));
  const known = people.filter(person => person.personId || !treeNames.has(personNameKey(person.name)));
  const isExact = (person: PersonRef) => personNameKey(person.name) === key || personNameKey(person.label) === key;
  const available = known.filter(person => !excludedKeys.includes(person.key));
  const exact = available.filter(isExact);
  const alreadySelected = Boolean(name) && !exact.length && known.some(isExact);
  const matches = searchMatcher(name);
  const options: { key: string; label: string; person: PickedPerson }[] = available.filter(person => matches(person.search))
    .map(person => ({ key: person.key, label: person.label, person: { name: person.name, ...(person.personId ? { personId: person.personId } : {}) } }));
  if (treeOnly) { /* nobody can be added */ }
  else if (name && !known.some(isExact)) options.push({ key: 'create', label: `${t.createPerson}: ${name}`, person: { name } });
  else if (name && allowNamesake && treeNames.has(key)) options.push({ key: 'create', label: `${t.createNamesake}: ${name}`, person: { name, createNew: true } });
  const highlightedIndex = Math.min(activeIndex, options.length - 1);

  useEffect(() => { if (autoFocus) { input.current?.focus(); setOpen(true); } }, [autoFocus]);

  useEffect(() => {
    if (!offered) return;
    typed.current ??= query;
    setQuery(offered.name); setActiveIndex(0);
    input.current?.focus(); setOpen(true);
  }, [offered]);
  const takeBack = () => { if (typed.current !== undefined) setQuery(typed.current); typed.current = undefined; };
  const close = () => { setOpen(false); takeBack(); };

  const choose = (person: PickedPerson) => {
    onSelect(person);
    setQuery('');
    takeBack();
    setOpen(multiple);
    setActiveIndex(0);
  };

  return (
    <form
      className={`relative min-w-0 ${direction === 'inline' ? 'flex min-h-0 flex-col' : ''}`}
      onSubmit={event => {
        event.preventDefault(); event.stopPropagation();
        // Several people with the typed name: the list stays open to pick one of them.
        if (name && !alreadySelected && exact.length < 2 && (exact.length || !treeOnly)) choose(exact.length ? { name: exact[0].name, personId: exact[0].personId } : { name });
        else { input.current?.focus(); setOpen(true); }
      }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close(); }}
      onClick={event => event.stopPropagation()}
    >
      <div className="flex gap-2 min-w-0">
        <input
          ref={input}
          role="combobox"
          aria-label={label || t.personName}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && highlightedIndex >= 0 ? `${listId}-${highlightedIndex}` : undefined}
          type="text"
          autoComplete="off"
          value={query}
          placeholder={t.choosePersonPlaceholder}
          onFocus={() => setOpen(true)}
          onChange={event => { typed.current = undefined; setQuery(event.target.value); setOpen(true); setActiveIndex(0); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault(); setOpen(true);
              setActiveIndex(index => Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
            } else if (event.key === 'Enter' && open && highlightedIndex >= 0) {
              event.preventDefault(); event.stopPropagation(); choose(options[highlightedIndex].person);
            } else if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); }
          }}
          className="min-w-0 flex-1 bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:ring-2 focus:ring-sepia-500 focus:outline-none"
        />
        <button type="submit" title={name ? (submitLabel || t.addPerson) : t.choosePersonHint} className="shrink-0 flex items-center justify-center gap-1.5 bg-sepia-700 hover:bg-sepia-600 px-3 py-2 rounded-lg text-sm text-on-oxblood">
          <UserPlus aria-hidden="true" size={16} />
          {submitLabel || t.addPerson}
        </button>
      </div>
      {alreadySelected && <p role="status" className="mt-1 text-xs text-slate-400">{addedText || t.personAlreadyAdded}</p>}
      {open && (
        <div className={`rounded border border-hairline bg-paper ${direction === 'inline' ? 'mt-2 flex min-h-0 flex-col' : `absolute inset-x-0 z-50 shadow-float ${direction === 'up' ? 'bottom-full mb-2' : 'top-full mt-1'}`}`}>
          <ul id={listId} role="listbox" aria-label={t.archivePeople} className={`overflow-y-auto py-1 ${direction === 'inline' ? 'max-h-[45dvh] min-h-0 overscroll-contain' : 'max-h-44'}`}>
            {options.map((option, index) => (
              <li
                id={`${listId}-${index}`} key={option.key} role="option" aria-selected={index === highlightedIndex}
                onMouseDown={event => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(option.person)}
                className={`cursor-pointer px-3 ${direction === 'inline' ? 'py-3' : 'py-2'} text-sm break-words ${index === highlightedIndex ? 'bg-slate-700 text-white' : 'text-slate-200 hover:bg-slate-800'}`}
              >{option.label}</li>
            ))}
          </ul>
          {options.length === 0 && <p className="px-3 pb-3 pt-1 text-xs text-slate-400">{known.length ? allAddedText || t.allPeopleAdded : t.noArchivePeople}</p>}
        </div>
      )}
    </form>
  );
};
