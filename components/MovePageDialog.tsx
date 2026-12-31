import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { ArchiveDocument, Language } from '../types';
import { PageNotMoved } from '../services/documentStorage';
import { isRefused } from '../services/members';
import { documentTitle } from '../hooks/useDocuments';
import { documentTranslations } from '../utils/documentTranslations';
import { formatPartialDate, markUnconfirmed } from '../utils/partialDates';
import { resolveCorrespondent, type PeopleDirectory } from '../utils/personDirectory';
import { comparePhotoDates } from '../utils/photoDates';
import { searchMatcher } from '../utils/textSearch';
import { translations } from '../utils/translations';
import { movePageTranslations } from '../utils/movePageTranslations';
import { ModalDialog } from './ModalDialog';

interface Props {
  number: number; // of the page
  documents: ArchiveDocument[]; // where it can go
  directory: PeopleDirectory;
  language: Language;
  /** Done when the page is moved. Trying again after a failure never adds it twice. */
  onMove: (to: string) => Promise<void>;
  onMoved: (to: ArchiveDocument) => void;
  onClose: () => void;
}

/** Chooses the document a page goes to, and stays open until it is there. */
export const MovePageDialog: React.FC<Props> = ({ number, documents, directory, language, onMove, onMoved, onClose }) => {
  const d = documentTranslations[language], m = movePageTranslations[language], t = translations[language];
  const group = useId();
  const search = useRef<HTMLInputElement>(null), open = useRef(true);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState('');
  const [moving, setMoving] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => { open.current = true; search.current?.focus(); return () => { open.current = false; }; }, []);

  const shown = useMemo(() => {
    const matches = searchMatcher(query);
    return documents.filter(item => matches(item.name, item.description, item.notes, item.location, item.date, ...[...item.senders, ...item.recipients].map(entry => directory.label(resolveCorrespondent(entry, directory.index))), documentTitle(item)))
      .sort((a, b) => comparePhotoDates({ dateOfPhoto: a.date, uploadDate: a.uploadDate }, { dateOfPhoto: b.date, uploadDate: b.uploadDate }));
  }, [documents, directory, query]);
  const target = shown.find(({ id }) => id === chosen); // never one that the search hides

  const move = async () => {
    if (!target || moving) return;
    setMoving(true); setProblem('');
    try { await onMove(target.id); if (open.current) onMoved(target); }
    catch (error) {
      console.error('Could not move the page', error);
      const reason = error instanceof PageNotMoved ? error.reason : 'unchanged';
      setProblem([isRefused(error) && t.noPermission, m.moveErrors[reason](documentTitle(target))].filter(Boolean).join(' '));
      setMoving(false);
    }
  };

  return <ModalDialog title={m.title(number)} note={m.help} language={language} busy={moving} onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); void move(); }} className="space-y-4">
      <fieldset disabled={moving} className="min-w-0 space-y-3">
        <input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label={d.search} placeholder={d.search} autoComplete="off"
          className="h-11 w-full rounded border border-edge bg-paper px-3 text-base text-ink focus:border-oxblood focus:outline-none sm:h-10 sm:text-sm" />
        <div role="radiogroup" aria-label={d.title} className="max-h-[45dvh] divide-y divide-hairline overflow-y-auto border border-hairline">
          {shown.map(item => <label key={item.id} className="flex min-h-[56px] cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-vellum">
            <input type="radio" name={group} checked={item.id === chosen} onChange={() => { setChosen(item.id); setProblem(''); }} className="h-4 w-4 shrink-0 accent-[rgb(var(--rk-action))]" />
            <img src={item.pages[0]?.thumbnailUrl} alt="" loading="lazy" className="h-11 w-9 shrink-0 object-contain" />
            <span className="min-w-0">
              <span className="line-clamp-2 break-words font-semibold">{documentTitle(item)}</span>
              <span className="block text-xs text-ink-soft">{[item.date && markUnconfirmed(formatPartialDate(item.date, language), item.unconfirmed?.date), `${d.pages}: ${item.pages.length}`].filter(Boolean).join(' · ')}</span>
            </span>
          </label>)}
        </div>
      </fieldset>
      {!shown.length && <p role="status" className="text-sm text-ink-soft">{d.none}</p>}
      {problem && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-4 py-3 text-sm">{problem}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-hairline pt-4">
        {moving && <p role="status" className="mr-auto flex items-center gap-2 text-sm text-ink-soft"><Loader2 size={16} className="animate-spin" aria-hidden="true" />{m.moving}</p>}
        <button type="button" disabled={moving} onClick={onClose} className="min-h-[44px] rounded border border-edge bg-paper px-4 text-sm font-semibold hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]">{t.treeCancel}</button>
        <button type="submit" disabled={!target || moving} className="min-h-[44px] rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px]">{m.submit}</button>
      </div>
    </form>
  </ModalDialog>;
};
