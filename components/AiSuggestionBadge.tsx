import React from 'react';
import { Sparkles } from 'lucide-react';
import type { Language, Photo } from '../types';
import { resolveFaceTag, type PeopleIndex, type PhotoPerson } from '../utils/personDirectory';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';

export const isAiMetadata = (photo: Photo, field: 'dateOfPhoto' | 'location' | 'description') =>
  Boolean(photo.aiMetadata?.[field]?.value && photo.aiMetadata[field]?.value === photo[field]);
export const isAiPerson = (photo: Photo, person: PhotoPerson, index: PeopleIndex) =>
  (photo.faceTags || []).some(tag => tag.aiSuggested && resolveFaceTag(tag, photo, index).key === person.key);
export const hasAiSuggestions = (photo: Photo) =>
  isAiMetadata(photo, 'dateOfPhoto') || isAiMetadata(photo, 'location') || isAiMetadata(photo, 'description') || (photo.faceTags || []).some(tag => tag.aiSuggested);

export const AiSuggestionBadge: React.FC<{ language: Language; compact?: boolean }> = ({ language, compact = false }) => {
  const t = aiSuggestionTranslations[language];
  return <span aria-label={t.badge} title={t.reviewHelp} className="inline-flex shrink-0 items-center gap-1 rounded-none border border-river-ink bg-paper px-1.5 py-0.5 text-xs font-semibold uppercase leading-none tracking-[0.06em] text-river-ink">
    <Sparkles size={11} aria-hidden="true" />{compact ? 'AI' : t.badge}
  </span>;
};
