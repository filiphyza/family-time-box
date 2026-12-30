import React, { useMemo, useRef, useState } from 'react';
import { Filter, FilterX, MapPin, PlusCircle, ScanLine, Search, Users } from 'lucide-react';
import type { FilterState, Language } from '../types';
import { translations } from '../utils/translations';
import type { PeopleDirectory } from '../utils/personDirectory';
import { TOUCH_QUERY } from '../hooks/useMediaQuery';
import { emptyFilters, hasFilters } from '../utils/archiveFilters';
import { MissingFilter } from './MissingFilter';
import { MultiFilter } from './MultiFilter';

interface ArchiveToolbarProps {
  filters: FilterState;
  onFiltersChange: (change: (filters: FilterState) => FilterState) => void;
  directory: PeopleDirectory;
  familyGroups: { label: string; members: string[] }[];
  locations: string[];
  language: Language;
  isEditing: boolean;
  onEditingChange?: (editing: boolean) => void;
  searchPlaceholder: string;
  addLabel: string;
  /** Missing for someone who may only look. */
  onAdd?: () => void;
  rescanFilter?: boolean; // whether to offer the photos whose scan is to be made again
  missingFilter?: boolean; // whether to offer the photos without a date, place or person
  sortControl?: React.ReactNode; // shown after the filters
  action?: React.ReactNode; // before the edit mode switch
}

/** Toolbar (Rieky v2) of the photo and document pages: thin, sticky under the header. */
export const ArchiveToolbar: React.FC<ArchiveToolbarProps> = ({ filters, onFiltersChange, directory, familyGroups, locations, language, isEditing, onEditingChange, searchPlaceholder, addLabel, onAdd, rescanFilter, missingFilter, sortControl, action }) => {
  const t = translations[language];
  const searchInput = useRef<HTMLInputElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const set = (change: Partial<FilterState>) => onFiltersChange(current => ({ ...current, ...change }));
  const peopleOptions = useMemo(() => {
    const options = directory.people.map(person => ({ value: person.key, label: person.label, search: person.search }));
    // A chosen name that is no longer used anywhere can still be unticked.
    const missing = filters.people.filter(key => !options.some(option => option.value === key));
    return [...missing.map(key => ({ value: key, label: key.replace(/^\w+:/, '') })), ...options];
  }, [directory, filters.people]);
  const locationOptions = useMemo(() => locations.map(place => ({ value: place, label: place })), [locations]);
  const activeFilterCount = filters.people.length + filters.locations.length + (filters.startDate || filters.endDate ? 1 : 0) + (filters.rescan ? 1 : 0) + (filters.missing?.length || 0);
  const reset = () => {
    onFiltersChange(emptyFilters);
    // The button goes away; the focus stays in the toolbar, without opening a phone's keyboard.
    if (!window.matchMedia(TOUCH_QUERY).matches) searchInput.current?.focus({ preventScroll: true });
  };
  const filterSelects = (
    <>
      <MultiFilter label={t.allPeople} icon={Users} options={peopleOptions} selected={filters.people}
        onChange={people => set({ people })} clearLabel={t.clearSelection} emptyLabel={t.noneYet}
        groups={familyGroups} groupsLabel={t.familyGroups} optionsLabel={t.peopleList} searchLabel={t.searchInList} noMatchesLabel={t.noMatches} />
      <MultiFilter label={t.allPlaces} icon={MapPin} options={locationOptions} selected={filters.locations}
        onChange={locations => set({ locations })} clearLabel={t.clearSelection} emptyLabel={t.noneYet}
        searchLabel={t.searchInList} noMatchesLabel={t.noMatches} />
      <div role="group" aria-label={t.yearRange} className="flex items-center gap-1.5 lg:gap-1">
        {(['startDate', 'endDate'] as const).map((field, index) => <React.Fragment key={field}>
          {index === 1 && <span aria-hidden="true" className="text-ink-soft">–</span>}
          <input type="number" inputMode="numeric" min={1800} max={2100} step={1}
            aria-label={field === 'startDate' ? t.yearFrom : t.yearTo} title={field === 'startDate' ? t.yearFrom : t.yearTo} placeholder={field === 'startDate' ? t.yearFromShort : t.yearToShort}
            value={filters[field]} onChange={event => set({ [field]: event.target.value.slice(0, 4) })}
            className="h-10 w-full min-w-0 rounded border border-edge bg-paper px-2.5 text-sm tabular-nums text-ink [appearance:textfield] placeholder:text-ink-soft focus:border-oxblood focus:outline-none lg:h-9 lg:w-[72px] lg:px-1.5 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
        </React.Fragment>)}
      </div>
      {missingFilter && <MissingFilter selected={filters.missing || []} onChange={missing => set({ missing })} language={language} />}
      {rescanFilter && <button type="button" aria-pressed={Boolean(filters.rescan)} aria-label={t.needsRescan} title={t.needsRescan} onClick={() => set({ rescan: !filters.rescan })}
        className={`flex h-10 shrink-0 items-center gap-2 rounded border px-3 text-sm lg:h-9 lg:px-2 ${filters.rescan ? 'border-oxblood bg-oxblood font-semibold text-on-oxblood' : 'border-edge bg-paper text-ink hover:border-ink-soft'}`}>
        <ScanLine size={16} strokeWidth={1.5} aria-hidden="true" /><span className="lg:hidden">{t.needsRescan}</span>
      </button>}
      {sortControl}
    </>
  );

  return (
    <div className="rk-painted sticky top-[var(--header-height)] z-20 -mx-4 border-b border-hairline px-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
      <span aria-hidden="true" className="rk-backdrop rk-backdrop-faint" />
      <div className="flex min-h-[var(--toolbar-height)] flex-wrap items-center gap-x-3 gap-y-2 py-2 lg:gap-x-2">
        <label className={`relative min-w-0 flex-1 basis-40 lg:max-w-xs ${rescanFilter ? 'lg:basis-20' : 'lg:basis-32'}`}>
          <span className="sr-only">{searchPlaceholder}</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-soft" size={18} strokeWidth={1.5} aria-hidden="true" />
          <input ref={searchInput} type="search" placeholder={searchPlaceholder} value={filters.searchTerm}
            onChange={event => set({ searchTerm: event.target.value })}
            className="h-10 w-full rounded border border-edge bg-paper pl-9 pr-3 text-[15px] text-ink focus:border-oxblood focus:outline-none lg:h-9" />
        </label>
        <div className="hidden items-center gap-2 lg:flex">{filterSelects}</div>
        <button type="button" onClick={() => setFiltersOpen(open => !open)} aria-expanded={filtersOpen} aria-controls="gallery-filters"
          className="flex h-10 shrink-0 items-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink lg:hidden">
          <Filter size={16} strokeWidth={1.5} aria-hidden="true" />{t.filter}{activeFilterCount > 0 && <span className="text-oxblood">({activeFilterCount})</span>}
        </button>
        {hasFilters(filters) && <button type="button" onClick={reset} aria-label={t.resetFilters} title={t.resetFilters}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded border border-edge bg-paper text-oxblood hover:border-ink-soft lg:h-9 lg:w-9">
          <FilterX size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>}
        {/* The view's own actions, at the end of the row */}
        <div className="ml-auto flex shrink-0 items-center gap-2.5 sm:gap-3 lg:gap-2">
          {action}
          {onEditingChange && <button type="button" role="switch" aria-checked={isEditing} onClick={() => onEditingChange(!isEditing)}
            className="flex min-h-[44px] items-center gap-2 text-sm font-semibold text-ink lg:min-h-[36px]">
            <span aria-hidden="true" className={`flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors ${isEditing ? 'border-action bg-action' : 'border-edge bg-paper'}`}>
              <span className={`h-3.5 w-3.5 rounded-full transition-transform ${isEditing ? 'translate-x-4 bg-on-action' : 'bg-ink-soft'}`} />
            </span>
            {t.editMode}
          </button>}
          {onAdd && <button type="button" onClick={onAdd} aria-label={addLabel}
            className="flex h-10 items-center justify-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action transition-colors hover:bg-action-hover lg:h-9 lg:px-3">
            <PlusCircle size={16} strokeWidth={1.5} aria-hidden="true" />
            <span className="hidden sm:inline">{addLabel}</span>
          </button>}
        </div>
      </div>
      {filtersOpen && <div id="gallery-filters" className="flex flex-col gap-2 pb-3 lg:hidden">{filterSelects}</div>}
    </div>
  );
};
