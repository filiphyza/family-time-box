import React from 'react';
import { Edit3, MapPin, X } from 'lucide-react';
import type { ArchiveDocument, Correspondent, Language } from '../types';
import { translations } from '../utils/translations';
import { documentTranslations } from '../utils/documentTranslations';
import { formatPartialDate } from '../utils/partialDates';
import { resolveCorrespondent, type PeopleDirectory } from '../utils/personDirectory';
import { useEscapeKey } from '../hooks/useOverlay';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import { SuggestButton } from './FamilySuggestions';
import { PhotoNavigation, swipeTargets, type PhotoNavigationProps } from './PhotoNavigation';
import { DocumentPages } from './DocumentPages';
import { UnconfirmedBadge } from './Unconfirmed';

interface DocumentViewerProps {
  document: ArchiveDocument;
  directory: PeopleDirectory;
  language: Language;
  pageId: string;
  onPageChange: (pageId: string) => void;
  onClose: () => void;
  onEdit?: () => void;
  /** Relatives' suggestions; only in the hosted archive. */
  family?: FamilySuggestionsApi;
  navigation: PhotoNavigationProps;
  restoringIds: ReadonlySet<string>;
}

export const DocumentViewer: React.FC<DocumentViewerProps> = ({ document, directory, language, pageId, onPageChange, onClose, onEdit, family, navigation, restoringIds }) => {
  const t = translations[language];
  const d = documentTranslations[language];
  const name = document.name?.trim();
  const DateHeading = name ? 'p' : 'h2'; // Without a name the date is the heading.
  useEscapeKey(onClose);
  const people = (label: string, entries: Correspondent[]) => entries.length > 0 && (
    <div role="group" aria-label={label} className="flex items-baseline gap-3">
      <span className="w-8 shrink-0 font-display text-base italic text-ink-soft">{label}</span>
      <div className="flex flex-wrap gap-2">
        {entries.map(entry => { const person = resolveCorrespondent(entry, directory.index); return (
          <span key={person.key} className="inline-flex flex-wrap items-center gap-2 border border-hairline bg-vellum px-2.5 py-1 text-sm text-ink">
            {directory.label(person)}{entry.unconfirmed && <UnconfirmedBadge language={language} />}
          </span>
        ); })}
      </div>
    </div>
  );
  const button = 'flex h-10 items-center justify-center gap-2 rounded-full border border-hairline bg-paper text-ink transition-colors hover:bg-vellum-deep';

  return (
    <div role="dialog" aria-modal="true" aria-label={d.viewer} className="rk-plate fixed inset-0 z-50 overflow-hidden bg-black animate-in fade-in duration-300">
      <PhotoNavigation {...navigation} />
      <div className="mx-auto flex h-full w-full max-w-[1500px] flex-col gap-3 p-3 md:gap-4 md:px-20 md:py-6">
        <div className="flex shrink-0 justify-end gap-3">
          {onEdit && <button type="button" onClick={onEdit} className={`${button} px-4 text-sm font-medium`}><Edit3 size={16} aria-hidden="true" />{d.edit}</button>}
          <button type="button" onClick={onClose} aria-label={t.close} className={`${button} w-10`}><X size={20} aria-hidden="true" /></button>
        </div>
        {/* Both parts stay on screen: the pages scroll on their own, and so do long details. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row md:gap-8">
          <div className="min-h-0 min-w-0 flex-1">
            <DocumentPages {...swipeTargets(navigation)} showRail pages={document.pages} activeId={pageId} onActiveChange={onPageChange} language={language} restoringIds={restoringIds} description={name || document.description} />
          </div>
          <aside aria-label={d.details} className="max-h-[32%] shrink-0 space-y-4 overflow-y-auto border border-hairline bg-paper p-4 md:max-h-full md:w-[320px] md:space-y-6 md:self-start md:p-7 lg:w-[360px]">
            <div className="space-y-2">
              {name && <h2 className="break-words font-serif text-2xl leading-tight text-ink md:text-3xl">{name}</h2>}
              {document.date ? (
                <DateHeading className={`font-serif leading-tight text-ink ${name ? 'text-lg' : 'text-2xl md:text-3xl'}`}>{formatPartialDate(document.date, language)}
                  {document.unconfirmed?.date && <span className="ml-2 inline-flex align-middle"><UnconfirmedBadge language={language} /></span>}</DateHeading>
              ) : <DateHeading className={`font-serif italic text-ink-soft ${name ? 'text-base' : 'text-xl md:text-2xl'}`}>{t.dateUnknown}</DateHeading>}
              {document.location && <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink-soft"><MapPin size={14} aria-hidden="true" />{document.location}
                {document.unconfirmed?.location && <UnconfirmedBadge language={language} />}</p>}
            </div>
            {(document.senders.length > 0 || document.recipients.length > 0) && <div className="space-y-3 border-t border-hairline pt-4">
              {people(d.from(document.senders.length), document.senders)}{people(d.to, document.recipients)}
            </div>}
            <p className={`border-t border-hairline pt-4 ${document.description ? 'whitespace-pre-line font-serif text-lg leading-relaxed text-ink' : 'text-sm italic text-ink-soft'}`}>{document.description || d.noDescription}</p>
            <SuggestButton family={family} kind="document" targetId={document.id} language={language} className="-ml-3 text-ink-soft" />
          </aside>
        </div>
      </div>
    </div>
  );
};
