import React, { useId, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { FamilyTreePerson, Language } from '../types';
import { foldText, searchMatcher } from '../utils/textSearch';
import { fanYears } from '../utils/familyFan';
import { translations } from '../utils/translations';

interface Props {
  people: FamilyTreePerson[];
  maidenNames: Map<string, { display: string }>;
  relationshipLabels: Map<string, string>;
  language: Language;
  onSelect: (personId: string) => void;
}

/** Finds a person in the tree; choosing one shows them in the chart and opens their details. */
export const TreeSearch: React.FC<Props> = ({ people, maidenNames, relationshipLabels, language, onSelect }) => {
  const t = translations[language];
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const results = useMemo(() => {
    const start = foldText(query);
    if (!start) return [];
    const matches = searchMatcher(query);
    return people
      .filter(person => matches(person.name, maidenNames.get(person.id)?.display, person.descriptionName, person.birthDate?.slice(0, 4), person.deathDate?.slice(0, 4)))
      .sort((a, b) => Number(foldText(b.name).startsWith(start)) - Number(foldText(a.name).startsWith(start)) || a.name.localeCompare(b.name));
  }, [people, maidenNames, query]);
  const active = Math.min(activeIndex, results.length - 1);
  const showList = open && Boolean(query.trim());

  const choose = (id: string) => {
    setQuery('');
    setOpen(false);
    onSelect(id);
  };
  const move = (step: number) => {
    const next = Math.max(0, Math.min(results.length - 1, active + step));
    setOpen(true);
    setActiveIndex(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="ft-search" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <Search size={16} aria-hidden="true" />
      <input ref={input} type="text" role="combobox" aria-label={t.treeSearch} placeholder={t.treeSearch} autoComplete="off" value={query}
        aria-expanded={showList} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setActiveIndex(0); setOpen(true); }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1); }
          else if (event.key === 'Enter' && showList && active >= 0) { event.preventDefault(); choose(results[active].id); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setQuery(''); setOpen(false); input.current?.blur(); }
        }} />
      {showList && <div className="ft-search-results">
        <ul id={listId} role="listbox" aria-label={t.treeSearch}>
          {results.map((person, index) => {
            const maidenName = maidenNames.get(person.id)?.display;
            const facts = [maidenName && `${t.treeMaidenName}: ${maidenName}`, fanYears(person.birthDate, person.deathDate, language), relationshipLabels.get(person.id)].filter(Boolean).join(' · ');
            return <li key={person.id} id={`${listId}-${index}`} role="option" aria-selected={index === active}
              onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActiveIndex(index)} onClick={() => choose(person.id)}>
              <strong>{person.name}</strong>{facts && <span>{facts}</span>}
            </li>;
          })}
        </ul>
        {!results.length && <p role="status">{t.noMatches}</p>}
      </div>}
    </div>
  );
};
