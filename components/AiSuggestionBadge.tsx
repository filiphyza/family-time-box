import React from 'react';
import { FileText, Sparkles } from 'lucide-react';
import type { Language, Photo } from '../types';
import { resolveFaceTag, type PeopleIndex, type PhotoPerson } from '../utils/personDirectory';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';
import { FROM_FILE } from '../utils/fileSource';

const FIELDS = ['dateOfPhoto', 'location', 'description'] as const;
/** Also what the photo's own file says: both wait for a yes. */
export const isAiMetadata = (photo: Photo, field: typeof FIELDS[number]) =>
  Boolean(photo.aiMetadata?.[field]?.value && photo.aiMetadata[field]?.value === photo[field]);
export const aiPersonTag = (photo: Photo, person: PhotoPerson, index: PeopleIndex) =>
  (photo.faceTags || []).find(tag => tag.aiSuggested && resolveFaceTag(tag, photo, index).key === person.key);
export const isAiPerson = (photo: Photo, person: PhotoPerson, index: PeopleIndex) => Boolean(aiPersonTag(photo, person, index));
const suggestionsOn = (photo: Photo) => [...FIELDS.filter(field => isAiMetadata(photo, field)).map(field => photo.aiMetadata![field]!), ...(photo.faceTags || []).filter(tag => tag.aiSuggested)];
export const hasAiSuggestions = (photo: Photo) => suggestionsOn(photo).length > 0;
/** For a mark that stands for all of them: the file only when nothing else suggested anything. */
export const suggestedOnlyBy = (photo: Photo) => suggestionsOn(photo).every(({ suggestedBy }) => suggestedBy === FROM_FILE) ? FROM_FILE : undefined;

export const AiSuggestionBadge: React.FC<{ language: Language; compact?: boolean; by?: string }> = ({ language, compact = false, by }) => {
  const t = aiSuggestionTranslations[language], fromFile = by === FROM_FILE, label = fromFile ? t.fromFile : t.badge, Icon = fromFile ? FileText : Sparkles;
  return <span aria-label={label} title={fromFile ? t.fromFileHelp : t.reviewHelp} className="inline-flex shrink-0 items-center gap-1 rounded-none border border-river-ink bg-paper px-1.5 py-0.5 text-xs font-semibold uppercase leading-none tracking-[0.06em] text-river-ink">
    <Icon size={11} aria-hidden="true" />{fromFile ? <span className="rk-from-file">{label}</span> : compact ? 'AI' : label}
  </span>;
};
