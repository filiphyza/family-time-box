import React, { useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ListChecks } from 'lucide-react';
import type { Language, Photo } from '../types';
import { usePopover } from '../hooks/usePopover';
import { translations } from '../utils/translations';
import { ALL_REVIEW_TYPES, REVIEW_TYPES, reviewItems, reviewType, type ReviewSource, type ReviewType, type SuggestedFor } from '../utils/photoReview';
import type { PeopleIndex } from '../utils/personDirectory';
import type { FaceSuggester } from '../utils/recognizedFaces';
import type { SeriesSuggester } from '../utils/seriesSuggestions';

const SOURCES: ReviewSource[] = ['relative', 'ai', 'family'];
const sourceName = (source: ReviewSource, language: Language) => source === 'relative' ? translations[language].fromTheFamily : source === 'ai' ? translations[language].reviewAi : translations[language].reviewUnconfirmed;
const fieldName = (type: ReviewType, language: Language) => {
  const t = translations[language];
  return { dateOfPhoto: t.reviewDates, location: t.reviewPlaces, person: t.reviewPeople, face: t.reviewFaces, series: t.reviewSeries, description: t.reviewDescriptions }[type.split(':')[1] as 'dateOfPhoto'];
};

/** Without relatives, their suggestions are no choice. */
const offered = (types: readonly ReviewType[], relatives: boolean) => types.filter(type => relatives || !type.startsWith('relative:'));

/** What the review is narrowed to, or an empty text when it covers everything (or nothing). */
export const reviewScope = (chosen: readonly ReviewType[], language: Language, relatives: boolean): string => {
  const types = offered(chosen, relatives);
  if (types.length === 0 || types.length === offered(ALL_REVIEW_TYPES, relatives).length) return '';
  const source = SOURCES.find(source => types.every(type => type.startsWith(`${source}:`)));
  if (source && types.length === REVIEW_TYPES[source].length) return sourceName(source, language);
  return source && types.length === 1 ? `${sourceName(source, language)} – ${fieldName(types[0], language)}` : translations[language].reviewSomeTypes;
};

interface ReviewButtonProps {
  photos: Photo[]; // the photos the gallery filters show
  index: PeopleIndex;
  recognized: FaceSuggester;
  suggested: SuggestedFor;
  seriesFor: SeriesSuggester;
  types: readonly ReviewType[];
  onTypesChange: (types: readonly ReviewType[]) => void;
  waiting: number; // photos in the review with these types
  onStart: () => void;
  language: Language;
}

/** Starts the review; the arrow beside it chooses which kinds of details it goes through. */
export const ReviewButton: React.FC<ReviewButtonProps> = ({ photos, index, recognized, suggested, seriesFor, types: allChosen, onTypesChange, waiting, onStart, language }) => {
  const t = translations[language];
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { trigger, panel, place } = usePopover(open, () => setOpen(false), () => 264, 'end');
  const types = offered(allChosen, Boolean(suggested)), narrowed = types.length < offered(ALL_REVIEW_TYPES, Boolean(suggested)).length;
  const scope = reviewScope(allChosen, language, Boolean(suggested));

  // Photos per type, and per group with each photo counted once.
  const counts = useMemo(() => {
    const result = new Map<ReviewType | ReviewSource, number>();
    if (!open) return result;
    for (const photo of photos) {
      const items = reviewItems(photo, index, recognized, suggested, seriesFor);
      for (const key of new Set([...items.map(reviewType), ...items.map(item => item.source)])) result.set(key, (result.get(key) || 0) + 1);
    }
    return result;
  }, [open, photos, index, recognized, suggested, seriesFor]);

  const set = (changed: readonly ReviewType[], chosen: boolean) =>
    onTypesChange(ALL_REVIEW_TYPES.filter(type => changed.includes(type) ? chosen : allChosen.includes(type)));
  const row = 'flex min-h-[40px] cursor-pointer items-center gap-2.5 pr-3 text-sm text-ink hover:bg-vellum lg:min-h-[34px]';
  const box = 'h-4 w-4 shrink-0 cursor-pointer accent-[rgb(var(--rk-action))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-oxblood';
  const count = (key: ReviewType | ReviewSource) => <span aria-hidden="true" className="shrink-0 text-xs font-normal tabular-nums text-ink-soft">{counts.get(key) || 0}</span>;

  return (
    <div className="ml-auto flex h-10 shrink-0 rounded border border-edge bg-paper text-sm font-semibold text-ink lg:h-9">
      <button type="button" onClick={onStart} aria-disabled={waiting === 0}
        title={waiting ? t.reviewStart : !types.length ? t.reviewChooseSome : scope ? t.reviewNothingChosen : t.reviewNothing}
        className="flex items-center gap-2 rounded-l px-2.5 hover:bg-vellum aria-disabled:cursor-not-allowed aria-disabled:text-ink-soft aria-disabled:hover:bg-transparent sm:pl-4 sm:pr-3">
        <ListChecks size={16} strokeWidth={1.5} className="hidden sm:block" aria-hidden="true" />
        <span>{t.review}{scope && <span className="sr-only sm:not-sr-only">: {scope}</span>}</span>
        {waiting > 0 && <span className="tabular-nums text-oxblood">({waiting})</span>}
      </button>
      <button ref={trigger} type="button" aria-label={t.reviewTypes} title={scope ? `${t.reviewTypes} (${scope})` : t.reviewTypes} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}
        className={`flex w-10 items-center justify-center rounded-r border-l border-edge hover:bg-vellum lg:w-9 ${narrowed ? 'text-oxblood' : 'text-ink-soft'}`}>
        <ChevronDown size={16} strokeWidth={narrowed ? 2.5 : 1.5} className={`transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && place && createPortal(
        <div ref={panel} id={panelId} role="group" aria-label={t.reviewTypes} style={{ left: place.left, top: place.top, width: place.width }}
          className="fixed z-40 max-h-[70vh] divide-y divide-hairline overflow-y-auto rounded border border-hairline bg-paper text-ink shadow-float">
          {SOURCES.filter(source => source !== 'relative' || suggested).map((source, position) => {
            const members: readonly ReviewType[] = REVIEW_TYPES[source];
            const chosen = members.filter(type => types.includes(type)).length;
            const name = sourceName(source, language);
            return <div key={source} role="group" aria-label={name} className="py-1.5">
              <label className={`${row} pl-3 font-semibold`}>
                <input type="checkbox" autoFocus={position === 0} aria-label={name} checked={chosen === members.length} onChange={() => set(members, chosen < members.length)}
                  ref={input => { if (input) input.indeterminate = chosen > 0 && chosen < members.length; }} className={box} />
                <span className="min-w-0 flex-1">{name}</span>{count(source)}
              </label>
              {members.length > 1 && members.map(type => <label key={type} className={`${row} pl-9`}>
                <input type="checkbox" aria-label={fieldName(type, language)} checked={types.includes(type)} onChange={event => set([type], event.target.checked)} className={box} />
                <span className="min-w-0 flex-1">{fieldName(type, language)}</span>{count(type)}
              </label>)}
            </div>;
          })}
        </div>,
        document.body,
      )}
    </div>
  );
};
