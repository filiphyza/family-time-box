import React, { useState } from 'react';
import { Photo, Language } from '../types';
import { translations } from '../utils/translations';
import { aiTarget, useAiRequests } from '../services/aiRequests';
import { hasThumbnail } from '../utils/thumbnails';
import { formatPartialDate, markUnconfirmed } from '../utils/partialDates';
import { formatRoute } from '../utils/route';
import { AddressLink } from './AddressLink';
import { Loader2, ScanLine, Sparkles } from 'lucide-react';
import { SelectMark } from './SelectMark';
import { AiSuggestionBadge, hasAiSuggestions, isAiMetadata, suggestedOnlyBy } from './AiSuggestionBadge';

interface PhotoCardProps {
  photo: Photo;
  onClick: (photo: Photo, event: React.MouseEvent) => void;
  selected?: boolean; // given while photos are being selected
  onStartSelecting?: (photo: Photo, event: React.MouseEvent) => void; // given where the mark is shown all the time
  isEditing: boolean;
  language: Language;
  people: string[]; // as shown: with years
  showPlace: boolean;
  /** Width / height of the print; the grid sizes the tile from it. */
  aspect: number;
  onAspect?: (photoId: string, aspect: number) => void;
}

/** One print in the justified PhotoGrid (Rieky v2): uncropped, captioned only when there is something to say. */
export const PhotoCard: React.FC<PhotoCardProps> = ({ photo, onClick, selected, onStartSelecting, isEditing, language, people, showPlace, aspect, onAspect }) => {
  const t = translations[language];
  const [loaded, setLoaded] = useState(false);
  const isRestoring = useAiRequests().isRunning(aiTarget('restore', photo.id));
  const label = photo.description || [photo.dateOfPhoto && markUnconfirmed(formatPartialDate(photo.dateOfPhoto, language), photo.unconfirmed?.date), people.slice(0, 3).join(', ')].filter(Boolean).join(' · ') || photo.fileName;
  const date = photo.dateOfPhoto && markUnconfirmed(formatPartialDate(photo.dateOfPhoto, language), photo.unconfirmed?.date);
  const place = showPlace && markUnconfirmed(photo.location?.trim() || '', photo.unconfirmed?.location);
  return (
    <AddressLink
      to={formatRoute({ page: 'photos', photo: photo.id, edit: isEditing })}
      data-photo={photo.id}
      onOpen={event => onClick(photo, event)}
      pressed={selected}
      title={label}
      className={`rk-tile group ${selected ? 'is-selected' : ''}`}
      style={{ '--ar': aspect } as React.CSSProperties}
    >
      <span className="rk-frame">
        <img
          loading="lazy"
          decoding="async"
          src={hasThumbnail(photo) ? photo.thumbnailUrl : (photo.restoredUrl || photo.originalUrl)}
          onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            setLoaded(true);
            if (width && height && Math.abs(width / height - aspect) > 0.01) onAspect?.(photo.id, width / height);
          }}
          onError={event => {
            const fullImage = photo.restoredUrl || photo.originalUrl;
            if (event.currentTarget.src !== fullImage) event.currentTarget.src = fullImage;
          }}
          alt={photo.description || "Family Photo"}
          className={`${loaded ? 'is-loaded' : ''} ${isRestoring ? 'is-busy' : ''}`}
        />
        <SelectMark selected={selected} onStart={onStartSelecting && (event => onStartSelecting(photo, event))} language={language} />
        <span className="rk-badges">
          {hasAiSuggestions(photo) && <AiSuggestionBadge by={suggestedOnlyBy(photo)} language={language} compact />}
          {isEditing && photo.needsRescan && (
            <span title={t.needsRescan} className="inline-flex items-center border border-oxblood bg-paper px-1.5 py-1 text-xs leading-none text-oxblood">
              <ScanLine size={12} aria-hidden="true" />
              <span className="sr-only">{t.needsRescan}</span>
            </span>
          )}
          {isRestoring && (
            <span className="inline-flex items-center gap-1 border border-hairline bg-paper px-1.5 py-1 text-xs font-semibold text-ink-soft">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              {t.restoring}
            </span>
          )}
          {photo.restoredUrl && !isRestoring && (
            <span title={t.restoredByAi} className="inline-flex items-center gap-1 border border-river-ink bg-paper px-1.5 py-1 text-xs font-semibold uppercase leading-none tracking-[0.06em] text-river-ink">
              <Sparkles size={12} aria-hidden="true" />
              <span className="sr-only">{t.restoredByAi}</span>
            </span>
          )}
        </span>
      </span>
      {(date || place) && (
        <span className="rk-tile-meta">
          {date && (
            <span className="rk-tile-date">
              {date}
              {isAiMetadata(photo, 'dateOfPhoto') && <AiSuggestionBadge by={photo.aiMetadata?.dateOfPhoto?.suggestedBy} language={language} compact />}
              {place && <span aria-hidden="true">·</span>}
            </span>
          )}
          {place && <span className="rk-tile-place" title={place}>{place}</span>}
          {place && isAiMetadata(photo, 'location') && <AiSuggestionBadge by={photo.aiMetadata?.location?.suggestedBy} language={language} compact />}
        </span>
      )}
      {photo.description && <span className="rk-tile-caption">{photo.description}</span>}
    </AddressLink>
  );
};
