import React, { useState } from 'react';
import { Images, ScanLine } from 'lucide-react';
import type { Language } from '../types';
import { seriesDates, type PhotoSeries } from '../utils/photoSeries';
import { hasThumbnail } from '../utils/thumbnails';
import { translations } from '../utils/translations';
import { formatRoute } from '../utils/route';
import { AddressLink } from './AddressLink';
import { SelectMark } from './SelectMark';
import './Documents.css';

interface Props {
  series: PhotoSeries;
  onClick: (series: PhotoSeries, event: React.MouseEvent) => void;
  /** Given while photos are being selected: whether all, some or none of its photos are. */
  selected?: boolean | 'mixed';
  /** Given where the mark is shown all the time. */
  onStartSelecting?: (series: PhotoSeries, event: React.MouseEvent) => void;
  isEditing: boolean;
  language: Language;
  aspect: number;
  onAspect: (photoId: string, aspect: number) => void;
}

/** A photo series as one item of the gallery: a stack of prints, like a document with several pages. */
export const SeriesCard: React.FC<Props> = ({ series, onClick, selected, onStartSelecting, isEditing, language, aspect, onAspect }) => {
  const t = translations[language];
  const [loaded, setLoaded] = useState(false);
  const { cover, photos, name } = series;
  const dates = seriesDates(photos, language);
  // Like the number and the dates, it is about the photos that the filters show.
  const needsRescan = isEditing && photos.some(photo => photo.needsRescan);
  const label = [name, dates, `${t.seriesPhotos}: ${photos.length}`, needsRescan && t.needsRescan].filter(Boolean).join(', ');
  return (
    <AddressLink to={formatRoute({ page: 'photos', series: series.id, edit: isEditing })} data-series={series.id} onOpen={event => onClick(series, event)} aria-label={label} pressed={selected} title={name}
      className={`rk-tile doc-tile group ${selected === true ? 'is-selected' : ''}`} style={{ '--ar': aspect } as React.CSSProperties}>
      <span className="rk-frame">
        {photos.length > 2 && <span aria-hidden="true" className="doc-sheet doc-sheet-2" />}
        {photos.length > 1 && <span aria-hidden="true" className="doc-sheet doc-sheet-1" />}
        <span aria-hidden="true" className="doc-paper" />
        <img loading="lazy" decoding="async" alt="" src={hasThumbnail(cover) ? cover.thumbnailUrl : (cover.restoredUrl || cover.originalUrl)}
          onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            setLoaded(true);
            if (width && height && Math.abs(width / height - aspect) > 0.01) onAspect(cover.id, width / height);
          }}
          onError={event => {
            const fullImage = cover.restoredUrl || cover.originalUrl;
            if (event.currentTarget.src !== fullImage) event.currentTarget.src = fullImage;
          }}
          className={loaded ? 'is-loaded' : ''} />
        <SelectMark selected={selected} onStart={onStartSelecting && (event => onStartSelecting(series, event))} language={language} />
        <span className="rk-badges">
          {needsRescan && <span title={t.needsRescan} className="inline-flex items-center border border-oxblood bg-paper px-1.5 py-1 text-xs leading-none text-oxblood"><ScanLine size={12} aria-hidden="true" /></span>}
          <span className="inline-flex items-center gap-1 border border-hairline bg-paper px-1.5 py-1 text-xs font-semibold leading-none tabular-nums text-ink"><Images size={12} aria-hidden="true" />{photos.length}</span>
        </span>
      </span>
      <span className="mt-1.5 max-w-full break-words font-serif text-base font-semibold leading-5 text-ink">{name}</span>
      {dates && <span className="rk-tile-meta !mt-0">{dates}</span>}
    </AddressLink>
  );
};
