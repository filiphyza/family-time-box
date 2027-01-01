import React from 'react';
import { Check, ChevronRight, X } from 'lucide-react';
import type { Language, Photo } from '../types';
import { translations } from '../utils/translations';
import { formatPartialDate } from '../utils/partialDates';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import { reviewFace, type ReviewItem } from '../utils/photoReview';
import { choiceKey, isUnconfirmedPerson, type PeopleDirectory } from '../utils/personDirectory';
import { AiSuggestionBadge, aiPersonTag } from './AiSuggestionBadge';
import { ConfirmSuggestion } from './ConfirmSuggestion';
import { FaceCutout } from './FaceCutout';
import { FamilySuggestionList } from './lazyDialogs';
import { SeriesReview, type SeriesAnswers } from './SeriesReview';
import { UnconfirmedBadge } from './Unconfirmed';

interface ReviewPanelProps {
  photo: Photo;
  items: ReviewItem[]; // of the types being reviewed
  scope: string; // what the review is narrowed to; empty when it covers everything
  otherItems: number; // details waiting on this photo that this review leaves out
  directory: PeopleDirectory;
  /** Relatives' suggestions; only in the hosted archive. */
  family?: FamilySuggestionsApi;
  seriesAnswers: SeriesAnswers;
  /** What was just done, with the way to undo it. */
  notice?: React.ReactNode;
  language: Language;
  othersLeft: number; // photos still waiting, besides this one
  onConfirm: (item: ReviewItem, certain: boolean) => void;
  onReject: (item: ReviewItem) => void; // the value goes, or this face is someone else
  onNext: () => void;
  onDone: () => void;
}

/** Review mode: what waits for confirmation on this photo, and the way to the next one. */
export const ReviewPanel: React.FC<ReviewPanelProps> = ({ photo, items: waiting, family, scope, otherItems, directory, seriesAnswers, notice, language, othersLeft, onConfirm, onReject, onNext, onDone }) => {
  const t = translations[language];
  const items = waiting.filter(item => item.field !== 'suggestion' && item.field !== 'series'), offers = waiting.flatMap(item => item.field === 'series' ? item.offer : []), suggestions = waiting.flatMap(item => item.field === 'suggestion' ? item.suggestion : []);
  const describe = (item: Exclude<ReviewItem, { field: 'suggestion' | 'series' }>) => item.field === 'person' ? { label: t.people, value: directory.label(item.person) }
    : item.field === 'face' ? { label: t.reviewFace, value: directory.label({ key: choiceKey(item.person), name: item.person.name }) }
    : item.field === 'dateOfPhoto' ? { label: t.dateTaken, value: formatPartialDate(photo.dateOfPhoto, language) }
    : item.field === 'location' ? { label: t.location, value: photo.location || '' }
    : { label: t.description, value: photo.description };
  const suggestedBy = (item: Exclude<ReviewItem, { field: 'suggestion' | 'series' }>) => item.field === 'person' ? aiPersonTag(photo, item.person, directory.index)?.suggestedBy : item.field === 'face' ? undefined : photo.aiMetadata?.[item.field]?.suggestedBy;
  const isUnsure = (item: ReviewItem) => item.source === 'ai' && (item.field === 'person' ? isUnconfirmedPerson(photo, item.person)
    : item.field === 'dateOfPhoto' ? Boolean(photo.unconfirmed?.date) : item.field === 'location' && Boolean(photo.unconfirmed?.location));
  const button = 'flex min-h-[36px] shrink-0 items-center gap-1.5 rounded border border-edge px-3 text-sm font-semibold text-ink hover:border-ink-soft';
  return <section aria-label={t.review} className="space-y-3 rounded border border-edge bg-paper p-3">
    <div className="flex items-baseline justify-between gap-2">
      <h3 className="font-display text-lg italic text-ink">{t.review}</h3>
      <p role="status" className="text-xs tabular-nums text-ink-soft">{t.reviewPhotosLeft}: {othersLeft + (waiting.length ? 1 : 0)}</p>
    </div>
    {scope && <p className="text-xs font-semibold text-ink">{scope}</p>}
    {family && suggestions.length > 0 && <FamilySuggestionList family={family} suggestions={suggestions} language={language} />}
    {notice}
    {items.length ? <>
      <p className="text-xs text-ink-soft">{t.reviewHelp}</p>
      <ul className="divide-y divide-hairline">
        {items.map(item => {
          const { label, value } = describe(item), face = reviewFace(photo, item, directory.index), unsure = isUnsure(item);
          const suggested = item.source === 'ai', rejectLabel = item.field === 'face' || item.field === 'person' ? t.notThisPerson : t.reviewReject;
          return <li key={item.field === 'person' ? item.person.key : item.field === 'face' ? `face:${item.face.id}` : item.field} className={`flex items-center justify-between gap-3 py-2 ${suggested ? 'flex-wrap' : ''}`}>
            {face && <FaceCutout src={photo.originalUrl} {...face} side={72} />}
            <div className={`min-w-0 space-y-1 ${face ? 'flex-1' : ''}`}>
              <p className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">{label}{item.source === 'ai' ? <AiSuggestionBadge by={suggestedBy(item)} language={language} compact /> : <UnconfirmedBadge language={language} />}
                {unsure && <UnconfirmedBadge language={language} compact />}</p>
              <p className="line-clamp-3 break-words text-sm text-ink">{value}</p>
            </div>
            <div className={suggested ? 'flex w-full flex-wrap gap-2 [&>button]:flex-1 [&>button]:justify-center [&>button]:whitespace-nowrap' : 'contents'}>
            {suggested && <button type="button" aria-label={`${rejectLabel}: ${rejectLabel === t.reviewReject ? `${label}, ` : ''}${value}`} onClick={() => onReject(item)} className={button}>
              <X size={16} aria-hidden="true" />{rejectLabel}
            </button>}
            <ConfirmSuggestion label={t.reviewConfirm} name={`${t.reviewConfirm}: ${label}, ${value}`} unsure={unsure} what={`${label}, ${value}`} language={language}
              className={button} icon={unsure ? undefined : <Check size={16} aria-hidden="true" />} onConfirm={certain => onConfirm(item, certain)} />
            </div>
          </li>;
        })}
      </ul>
    </> : !waiting.length && <p className="text-sm text-ink">{scope ? (othersLeft ? t.reviewChosenDone : t.reviewAllChosenDone) : othersLeft ? t.reviewPhotoDone : t.reviewAllDone}</p>}
    {offers.map(offer => <SeriesReview key={offer.kind === 'value' ? offer.field : offer.kind} photo={photo} suggestion={offer} answers={seriesAnswers} language={language} />)}
    {otherItems > 0 && <p className="text-xs text-ink-soft">{t.reviewOtherItems}: <span className="tabular-nums">{otherItems}</span></p>}
    {othersLeft > 0 ? <button type="button" onClick={onNext} className="flex min-h-[40px] w-full items-center justify-center gap-1 rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover">
      {waiting.length ? t.reviewSkip : t.reviewNext}<ChevronRight size={16} aria-hidden="true" />
    </button> : !waiting.length && <button type="button" onClick={onDone} className="flex min-h-[40px] w-full items-center justify-center rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover">{t.reviewFinish}</button>}
  </section>;
};
