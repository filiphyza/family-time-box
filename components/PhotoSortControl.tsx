import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { Language } from '../types';
import { translations } from '../utils/translations';
import { PHOTO_SORT_FIELDS, sortByField, type PhotoSort, type PhotoSortField } from '../utils/photoSort';

interface PhotoSortControlProps { sort: PhotoSort; onChange: (sort: PhotoSort) => void; language: Language }

/** What the gallery is sorted by, and a button that turns the order around. */
export const PhotoSortControl: React.FC<PhotoSortControlProps> = ({ sort, onChange, language }) => {
  const t = translations[language];
  const fields: Record<PhotoSortField, string> = { date: t.sortDate, location: t.sortLocation, upload: t.sortUpload };
  const ascending = sort.direction === 'asc';
  const order = sort.field === 'location' ? (ascending ? t.sortAZ : t.sortZA) : ascending ? t.sortOldest : t.sortNewest;
  const Arrow = ascending ? ArrowUp : ArrowDown;
  return (
    <div className="flex items-center gap-1.5">
      <div className="relative min-w-0 flex-1 lg:flex-none">
        <select aria-label={t.sortBy} title={t.sortBy} value={sort.field} onChange={event => onChange(sortByField(event.target.value as PhotoSortField))}
          className="h-10 w-full appearance-none rounded border border-edge bg-paper pl-3 pr-8 text-sm text-ink focus:border-oxblood focus:outline-none lg:h-9 lg:pl-2.5 lg:pr-7">
          {PHOTO_SORT_FIELDS.map(field => <option key={field} value={field}>{fields[field]}</option>)}
        </select>
        <ArrowUpDown size={14} strokeWidth={1.5} className="pointer-events-none absolute right-2.5 lg:right-2 top-1/2 -translate-y-1/2 text-ink-soft" aria-hidden="true" />
      </div>
      <button type="button" aria-label={`${t.sortOrder}: ${order}`} title={order} onClick={() => onChange({ ...sort, direction: ascending ? 'desc' : 'asc' })}
        className="flex h-10 shrink-0 items-center gap-2 rounded border border-edge bg-paper px-3 text-sm text-ink hover:border-ink-soft lg:h-9 lg:px-2">
        <Arrow size={16} strokeWidth={1.5} aria-hidden="true" /><span className="lg:hidden">{order}</span>
      </button>
    </div>
  );
};
