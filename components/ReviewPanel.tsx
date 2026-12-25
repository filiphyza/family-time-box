import React from 'react';
import { Check, ChevronRight } from 'lucide-react';
import type { Language, Photo } from '../types';
import { translations } from '../utils/translations';
import { formatPartialDate } from '../utils/partialDates';
import type { ReviewItem } from '../utils/photoReview';
import type { PeopleDirectory } from '../utils/personDirectory';
import { AiSuggestionBadge } from './AiSuggestionBadge';
import { UnconfirmedBadge } from './Unconfirmed';

interface ReviewPanelProps {
  photo: Photo;
  items: ReviewItem[]; // of the types being reviewed
  scope: string; // what the review is narrowed to; empty when it covers everything
  otherItems: number; // details waiting on this photo that this review leaves out
  directory: PeopleDirectory;
  language: Language;
  othersLeft: number; // photos still waiting, besides this one
  onConfirm: (item: ReviewItem) => void;
  onNext: () => void;
  onDone: () => void;
}

/** Review mode: what waits for confirmation on this photo, and the way to the next one. */
export const ReviewPanel: React.FC<ReviewPanelProps> = ({ photo, items, scope, otherItems, directory, language, othersLeft, onConfirm, onNext, onDone }) => {
  const t = translations[language];
  const describe = (item: ReviewItem) => item.field === 'person' ? { label: t.people, value: directory.label(item.person) }
    : item.field === 'dateOfPhoto' ? { label: t.dateTaken, value: formatPartialDate(photo.dateOfPhoto, language) }
    : item.field === 'location' ? { label: t.location, value: photo.location || '' }
    : { label: t.description, value: photo.description };
  return <section aria-label={t.review} className="space-y-3 rounded border border-edge bg-paper p-3">
    <div className="flex items-baseline justify-between gap-2">
      <h3 className="font-display text-lg italic text-ink">{t.review}</h3>
      <p role="status" className="text-xs tabular-nums text-ink-soft">{t.reviewPhotosLeft}: {othersLeft + (items.length ? 1 : 0)}</p>
    </div>
    {scope && <p className="text-xs font-semibold text-ink">{scope}</p>}
    {items.length ? <>
      <p className="text-xs text-ink-soft">{t.reviewHelp}</p>
      <ul className="divide-y divide-hairline">
        {items.map(item => {
          const { label, value } = describe(item);
          return <li key={item.field === 'person' ? item.person.key : item.field} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0 space-y-1">
              <p className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">{label}{item.source === 'ai' ? <AiSuggestionBadge language={language} compact /> : <UnconfirmedBadge language={language} />}</p>
              <p className="line-clamp-3 break-words text-sm text-ink">{value}</p>
            </div>
            <button type="button" aria-label={`${t.reviewConfirm}: ${label}, ${value}`} onClick={() => onConfirm(item)}
              className="flex min-h-[36px] shrink-0 items-center gap-1.5 rounded border border-edge px-3 text-sm font-semibold text-ink hover:border-ink-soft">
              <Check size={16} aria-hidden="true" />{t.reviewConfirm}
            </button>
          </li>;
        })}
      </ul>
    </> : <p className="text-sm text-ink">{scope ? (othersLeft ? t.reviewChosenDone : t.reviewAllChosenDone) : othersLeft ? t.reviewPhotoDone : t.reviewAllDone}</p>}
    {otherItems > 0 && <p className="text-xs text-ink-soft">{t.reviewOtherItems}: <span className="tabular-nums">{otherItems}</span></p>}
    {othersLeft > 0 ? <button type="button" onClick={onNext} className="flex min-h-[40px] w-full items-center justify-center gap-1 rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover">
      {items.length ? t.reviewSkip : t.reviewNext}<ChevronRight size={16} aria-hidden="true" />
    </button> : !items.length && <button type="button" onClick={onDone} className="flex min-h-[40px] w-full items-center justify-center rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover">{t.reviewFinish}</button>}
  </section>;
};
