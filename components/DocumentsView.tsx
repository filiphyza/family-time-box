import React, { useEffect, useMemo, useState } from 'react';
import { formatRoute } from '../utils/route';
import { AddressLink } from './AddressLink';
import { ArrowLeft, Files, FilterX, Loader2, PlusCircle, Sparkles } from 'lucide-react';
import type { ArchiveDocument, DocumentPage, FilterState, Language } from '../types';
import { translations } from '../utils/translations';
import { documentTranslations } from '../utils/documentTranslations';
import { emptyFilters, filterArchive, hasFilters, yearSpan } from '../utils/archiveFilters';
import { collectArchiveLocations } from '../utils/locations';
import { formatPartialDate, markUnconfirmed } from '../utils/partialDates';
import { comparePhotoDates } from '../utils/photoDates';
import { resolveCorrespondent, type PeopleDirectory } from '../utils/personDirectory';
import * as AiService from '../services/aiProvider';
import { AiResultUnused, aiTarget, runAiRequest, useAiRequests } from '../services/aiRequests';
import { documentTitle, type DocumentsApi, type ImportFailure } from '../hooks/useDocuments';
import { usePageScrollLock } from '../hooks/useOverlay';
import { ArchiveToolbar } from './ArchiveToolbar';
import { DocumentEditor } from './DocumentEditor';
import { LostEdits } from './LostEdits';
import { DocumentViewer } from './DocumentViewer';
import { PhotoGallerySkeleton } from './PhotoGallerySkeleton';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import { FamilySuggestionsButton } from './FamilySuggestions';
import type { Permissions } from '../utils/roles';
import type { PhotoNavigationProps } from './PhotoNavigation';
import { UploadZone } from './UploadZone';
import './PhotoGrid.css';
import './Documents.css';

interface DocumentsViewProps {
  api: DocumentsApi;
  directory: PeopleDirectory;
  familyGroups: { label: string; members: string[] }[];
  knownLocations: string[]; // places used anywhere in the archive
  filters: FilterState;
  onFiltersChange: (change: (filters: FilterState) => FilterState) => void;
  place: DocumentPlace;
  onPlaceChange: (change: (place: DocumentPlace) => DocumentPlace) => void;
  isEditing: boolean;
  onEditingChange: (editing: boolean) => void;
  navigationEdge: PhotoNavigationProps['activeEdge'];
  language: Language;
  can: Permissions;
  /** Relatives' suggestions; only in the hosted archive. */
  family?: FamilySuggestionsApi;
}

/** The document that is open and its page, or adding one. */
export interface DocumentPlace { id: string | null; pageId: string; adding: boolean }

const DocumentCard: React.FC<{ document: ArchiveDocument; correspondence: string; isEditing: boolean; language: Language; onOpen: () => void }> = ({ document, correspondence, isEditing, language, onOpen }) => {
  const d = documentTranslations[language];
  const [loaded, setLoaded] = useState(false);
  const cover = document.pages[0];
  const date = document.date && markUnconfirmed(formatPartialDate(document.date, language), document.unconfirmed?.date);
  const name = document.name?.trim();
  const label = [name || document.description || correspondence || cover.fileName, date].filter(Boolean).join(' · ');
  return (
    <AddressLink to={formatRoute({ page: 'documents', document: document.id, edit: isEditing })} onOpen={onOpen} title={label} className="rk-tile doc-tile group" style={{ '--ar': Math.min(Math.max(cover.aspect || 0.7, 0.4), 3) } as React.CSSProperties}>
      <span className="rk-frame">
        {document.pages.length > 2 && <span aria-hidden="true" className="doc-sheet doc-sheet-2" />}
        {document.pages.length > 1 && <span aria-hidden="true" className="doc-sheet doc-sheet-1" />}
        <span aria-hidden="true" className="doc-paper" />
        <img loading="lazy" decoding="async" src={cover.thumbnailUrl} alt={label} onLoad={() => setLoaded(true)} className={loaded ? 'is-loaded' : ''} />
        <span className="rk-badges">
          {document.pages.some(page => page.restoredUrl) && <span title={d.restored} className="inline-flex items-center border border-river-ink bg-paper px-1.5 py-1 text-river-ink"><Sparkles size={12} aria-hidden="true" /><span className="sr-only">{d.restored}</span></span>}
          {document.pages.length > 1 && <span aria-label={`${d.pages}: ${document.pages.length}`} className="inline-flex items-center gap-1 border border-hairline bg-paper px-1.5 py-1 text-xs font-semibold leading-none tabular-nums text-ink"><Files size={12} aria-hidden="true" />{document.pages.length}</span>}
        </span>
      </span>
      {name && <span className="break-words font-serif text-base font-semibold leading-5 text-ink">{name}</span>}
      {date && <span className="rk-tile-meta">{date}</span>}
      {correspondence && <span className="text-sm leading-5 text-ink">{correspondence}</span>}
      {document.description && <span className="rk-tile-caption">{document.description}</span>}
    </AddressLink>
  );
};

/** The Documents page: like the photo gallery, for things with several pages. */
export const DocumentsView: React.FC<DocumentsViewProps> = ({ api, place, onPlaceChange, directory, familyGroups, knownLocations, filters, onFiltersChange, isEditing, onEditingChange, navigationEdge, language, can, family }) => {
  const d = documentTranslations[language];
  const [failures, setFailures] = useState<ImportFailure[]>([]);
  const { id: openId, pageId, adding } = place;
  const setAdding = (adding: boolean) => onPlaceChange(current => ({ ...current, adding }));
  const setPageId = (pageId: string) => onPlaceChange(current => ({ ...current, pageId }));
  const close = () => onPlaceChange(current => ({ ...current, id: null }));
  const [sequence, setSequence] = useState<string[]>([]); // stays the same while the open document is edited
  const { isRunning } = useAiRequests();
  usePageScrollLock(Boolean(openId));

  const names = (entries: ArchiveDocument['senders']) => entries.map(entry => markUnconfirmed(resolveCorrespondent(entry, directory.index).name, entry.unconfirmed)).join(', ');
  const correspondenceOf = (document: ArchiveDocument) => {
    const from = names(document.senders), to = names(document.recipients);
    return from && to ? `${from} → ${to}` : from ? `${d.from(document.senders.length)}: ${from}` : to ? `${d.to}: ${to}` : '';
  };
  const shown: ArchiveDocument[] = useMemo(() => filterArchive<ArchiveDocument>(api.documents, filters, document => {
    const people = [...document.senders, ...document.recipients].map(entry => resolveCorrespondent(entry, directory.index));
    return { texts: [document.name, document.description, document.notes, document.location, ...people.map(directory.label)], personKeys: people.map(person => person.key), location: document.location, date: document.date };
  }).sort((a, b) => comparePhotoDates({ dateOfPhoto: a.date, uploadDate: a.uploadDate }, { dateOfPhoto: b.date, uploadDate: b.uploadDate })), [api.documents, filters, directory]);
  const documentLocations = useMemo(() => collectArchiveLocations(api.documents), [api.documents]);
  const meta = [d.count(shown.length), yearSpan(shown.map(document => document.date))].filter(Boolean).join(' · ');

  const open = (document: ArchiveDocument, among: string[]) => { setSequence(among); onPlaceChange(() => ({ id: document.id, pageId: document.pages[0].id, adding: false })); };
  const byId = new Map<string, ArchiveDocument>(api.documents.map(document => [document.id, document]));
  const current = openId ? byId.get(openId) : undefined;
  // Opened by its address: it stands among the documents the filters show.
  const among = useMemo(() => {
    if (!openId || sequence.includes(openId)) return sequence;
    const listed = shown.map(document => document.id);
    return listed.includes(openId) ? listed : api.documents.map(document => document.id);
  }, [openId, sequence, shown, api.documents]);
  useEffect(() => { if (current && among !== sequence) setSequence(among); }, [current, among, sequence]);
  const available = among.filter(id => byId.has(id));
  const index = current ? available.indexOf(current.id) : -1;
  const goTo = (step: -1 | 1) => { const next = byId.get(available[index + step]); if (next) open(next, among); };
  const navigation: PhotoNavigationProps = {
    index, total: available.length, language, activeEdge: navigationEdge, onPrevious: () => goTo(-1), onNext: () => goTo(1),
    labels: { group: d.navigation, position: d.position, previous: d.previous, next: d.next },
  };

  const create = async (files: FileList) => {
    setFailures([]);
    const result = await api.create([...files]);
    setFailures(result.failures);
    if (!result.id) return;
    // Straight to the details and the order of the pages.
    onEditingChange(true);
    open(api.get(result.id)!, [result.id, ...shown.map(document => document.id)]);
  };

  // Goes on when this page of the app is left; everything it needs lives in `api`.
  const restore = (document: ArchiveDocument, page: DocumentPage, options: AiService.RestorationOptions) => {
    const provider = AiService.getRestorationProvider(); // may be changed in Settings meanwhile
    const name = document.name?.trim() || page.fileName;
    void runAiRequest({
      target: aiTarget('restore', document.id, page.id), name,
      order: () => AiService.restorePhoto(page.originalUrl, options, provider),
      deliver: (archive, { image }) => api.saveResult(archive, document.id, image, (stored, reference) => {
        const current = stored.pages.find(item => item.id === page.id);
        if (!current) throw new AiResultUnused('gone');
        if (current.originalUrl !== reference(page.originalUrl)) throw new AiResultUnused('replaced');
        if (current.restoredUrl !== reference(page.restoredUrl)) throw new AiResultUnused('newer');
      }, (target, images) => ({ ...target, pages: target.pages.map(item => item.id === page.id ? { ...item, ...images } : item) })),
      keep: ({ image }) => ({ image }),
      explain: (error, language) => AiService.getRestorationErrorMessage(error, language, provider),
    });
  };

  const failureList = failures.length > 0 && (
    <div role="alert" className="mb-6 border-l-[3px] border-oxblood bg-vellum px-6 py-4 text-ink">
      {failures.map((failure, position) => <p key={position}>{failure.fileName}: {d.importErrors[failure.reason]}</p>)}
    </div>
  );
  // Also without the document open: a list that looks complete would hide it.
  const problems = api.documents.flatMap(document => {
    const { failed, waiting } = api.saveErrors[document.id] || {};
    const message = failed ? d.saveFailed : waiting ? d.notSaved : null;
    return message ? [{ id: document.id, name: documentTitle(document), message }] : [];
  });
  const startAdding = () => { setFailures([]); setAdding(true); };

  if (adding && can.edit) return (
    <div className="mx-auto max-w-3xl space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <button type="button" disabled={Boolean(api.progress)} onClick={() => { setAdding(false); setFailures([]); }} className="flex min-h-[44px] items-center gap-2 text-sm font-semibold text-ink-soft hover:text-ink disabled:opacity-50"><ArrowLeft size={16} aria-hidden="true" />{d.back}</button>
      <div className="space-y-2 text-center"><h1 className="text-3xl font-bold text-ink">{d.addTitle}</h1><p className="text-ink-soft">{d.addDesc}</p></div>
      {failureList}
      <UploadZone onFileSelect={create} language={language} disabled={api.loading} progress={api.progress} title={d.dropTitle} description={d.dropDesc} progressTitle={d.adding} />
    </div>
  );

  const restoringIds = new Set((current?.pages || []).filter(page => isRunning(aiTarget('restore', current!.id, page.id))).map(page => page.id));
  const pageProps = { language, directory, pageId, onPageChange: setPageId, onClose: close, navigation, restoringIds };
  return (
    <div className="rk-gallery">
      {failureList}
      {!current && <LostEdits api={api} language={language} />}
      {!current && problems.length > 0 && <div role="status" className="mb-6 border-l-[3px] border-oxblood bg-vellum px-6 py-4 text-ink">
        {problems.map(({ id, name, message }) => <p key={id}>{name}: {message}</p>)}
      </div>}
      <div className="rk-titleband flex items-center gap-4 sm:gap-5">
        <div className="rk-titleblock"><div className="rk-title-line">
          <h1>{d.title}</h1>
          {!api.loading && !api.loadError && <span className="rk-title-meta">{meta}</span>}
        </div></div>
        {api.progress && <Loader2 size={18} className="animate-spin text-ink-soft" aria-hidden="true" />}
        {family && <div className="ml-auto"><FamilySuggestionsButton family={family} suggestions={family.waiting('document')} language={language} /></div>}
      </div>
      {api.loadError ? (
        <div role="alert" className="space-y-4 border border-oxblood bg-vellum p-6 text-ink">
          <p>{api.loadError === 'denied' ? d.loadDenied : api.loadError === 'lost' ? d.lost : d.loadFailed}</p>
          <button type="button" onClick={() => void api.load()} className="rounded border border-edge bg-paper px-4 py-2 text-sm font-semibold">{d.retry}</button>
          {api.loadError === 'lost' && <>
            <p className="text-sm text-ink-soft">{d.startNewHelp}</p>
            <button type="button" disabled={api.loading} onClick={() => { if (window.confirm(d.startNewConfirm)) void api.replaceLost(); }} className="rounded border border-edge bg-paper px-4 py-2 text-sm font-semibold">{d.startNew}</button>
          </>}
        </div>
      ) : <>
        <ArchiveToolbar filters={filters} onFiltersChange={onFiltersChange} directory={directory} familyGroups={familyGroups} locations={documentLocations} language={language}
          isEditing={isEditing} onEditingChange={can.edit ? onEditingChange : undefined} searchPlaceholder={d.search} addLabel={d.add} onAdd={can.edit ? startAdding : undefined} />
        <div className="pt-6 sm:pt-8">
          {api.loading && !api.documents.length ? <PhotoGallerySkeleton label={d.loading} /> : shown.length ? (
            <div className="rk-grid">
              {shown.map(document => <DocumentCard key={document.id} document={document} correspondence={correspondenceOf(document)} isEditing={isEditing} language={language} onOpen={() => open(document, shown.map(item => item.id))} />)}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 py-20 text-center">
              <h2 className="text-[26px] leading-8 text-ink">{d.none}</h2>
              {hasFilters(filters) && <button type="button" onClick={() => onFiltersChange(emptyFilters)} className="flex min-h-[44px] items-center gap-2 rounded border border-edge bg-paper px-4 text-sm font-semibold text-ink hover:border-ink-soft sm:min-h-[36px]"><FilterX size={16} strokeWidth={1.5} aria-hidden="true" />{translations[language].resetFilters}</button>}
              {can.edit && <button type="button" onClick={startAdding} className="flex min-h-[44px] items-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover sm:min-h-[36px]"><PlusCircle size={16} strokeWidth={1.5} aria-hidden="true" />{d.add}</button>}
            </div>
          )}
        </div>
      </>}
      {current && (isEditing
        ? <DocumentEditor key={current.id} {...pageProps} document={current} api={api} can={can} family={family} locations={knownLocations} onView={() => onEditingChange(false)} onRestore={(page, options) => restore(current, page, options)} />
        : <DocumentViewer key={current.id} {...pageProps} document={current} family={family} onEdit={can.edit ? () => onEditingChange(true) : undefined} />)}
    </div>
  );
};
