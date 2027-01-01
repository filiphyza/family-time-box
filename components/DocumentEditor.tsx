import React, { useEffect, useId, useRef, useState } from 'react';
import { Loader2, MapPin, RotateCcw, Sparkles, Trash2, Undo2, Wand2, X } from 'lucide-react';
import type { ArchiveDocument, Correspondent, DocumentPage, Language, QuarterTurns } from '../types';
import { translations } from '../utils/translations';
import { documentTranslations } from '../utils/documentTranslations';
import { movePageTranslations } from '../utils/movePageTranslations';
import { normalizePersonName } from '../utils/people';
import { resolveCorrespondent, type PeopleDirectory } from '../utils/personDirectory';
import * as AiService from '../services/aiProvider';
import { AiResultUnused, aiTarget, runAiRequest, useAiRequests } from '../services/aiRequests';
import { PageNotMoved } from '../services/documentStorage';
import { rotatePicture, storageService } from '../services/storageService';
import { trackWork } from '../utils/unsavedWork';
import { useEscapeKey } from '../hooks/useOverlay';
import { useUnsavedInput } from '../hooks/useUnsavedInput';
import { saveTyped } from '../utils/typedText';
import { documentTitle, type DocumentsApi } from '../hooks/useDocuments';
import type { Permissions } from '../utils/roles';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import { HistoryButton } from './HistoryButton';
import { FamilySuggestionList, MovePageDialog } from './lazyDialogs';
import { PhotoNavigation, swipeTargets, type PhotoNavigationProps } from './PhotoNavigation';
import { AiFailure, EditorSection } from './PhotoEditor';
import { PhotoDateField } from './PhotoDateField';
import { UnconfirmedCheckbox } from './Unconfirmed';
import { RestoreInstructions } from './RestoreInstructions';
import { RotateButtons } from './RotateButtons';
import { CorrespondentField } from './CorrespondentField';
import { LostEdits } from './LostEdits';
import { DocumentPages } from './DocumentPages';
import { PageOrganizer } from './PageOrganizer';

interface DocumentEditorProps {
  document: ArchiveDocument;
  api: DocumentsApi;
  can: Permissions;
  /** Relatives' suggestions; only in the hosted archive. */
  family?: FamilySuggestionsApi;
  directory: PeopleDirectory;
  locations: string[];
  language: Language;
  pageId: string;
  onPageChange: (pageId: string) => void;
  onClose: () => void;
  onView: () => void;
  navigation: PhotoNavigationProps;
  restoringIds: ReadonlySet<string>; // pages being restored
  onRestore: (page: DocumentPage, options: AiService.RestorationOptions) => void;
}

const focusOn = (element: HTMLElement | null) => element?.focus(); // when it appears, not with every render

export const DocumentEditor: React.FC<DocumentEditorProps> = ({ document, api, can, family, directory, locations, language, pageId, onPageChange, onClose, onView, navigation, restoringIds, onRestore }) => {
  const t = translations[language];
  const d = documentTranslations[language], m = movePageTranslations[language];
  const id = useId();
  const { isRunning } = useAiRequests();
  const describeTarget = aiTarget('describe', document.id);
  const isAnalyzing = isRunning(describeTarget);
  const [isDeleting, setIsDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [error, setError] = useState<string[] | null>(null);
  const [restoreOptionsOpen, setRestoreOptionsOpen] = useState(false);
  // Instructions belong to one page; they never carry over to the next one.
  const [instructions, setInstructions] = useState<{ pageId: string; notes: string; presets: AiService.RestorationPreset[] }>({ pageId, notes: '', presets: [] });
  const pageInstructions = instructions.pageId === pageId ? instructions : { pageId, notes: '', presets: [] };
  const { notes: restoreNotes, presets: restorePresets } = pageInstructions;
  useUnsavedInput(Boolean(instructions.notes.trim()));
  const page = document.pages.find(item => item.id === pageId) || document.pages[0];
  const pageRestoring = restoringIds.has(page.id);
  const [removingRestored, setRemovingRestored] = useState(false);
  const removingRef = useRef(false);
  const [removal, setRemoval] = useState<{ pageId: string; done: boolean } | null>(null); // how the last one ended
  const [rotation, setRotation] = useState<{ pageId: string; state: 'running' | 'failed' } | null>(null);
  const rotating = rotation?.state === 'running';
  const [moving, setMoving] = useState<{ page: DocumentPage; number: number } | null>(null);
  const [movedTo, setMovedTo] = useState<string | null>(null); // the name of the document
  const [removingPage, setRemovingPage] = useState(false);
  const working = isAnalyzing || removingRestored || removingPage || rotating || Boolean(api.progress) || document.pages.some(item => restoringIds.has(item.id));
  useEscapeKey(onClose, !isDeleting);
  useEffect(() => saveTyped, []); // a field that disappears is not left

  const update = (change: Partial<ArchiveDocument> | ((current: ArchiveDocument) => ArchiveDocument), typing = false) =>
    api.update(document.id, current => typeof change === 'function' ? change(current) : { ...current, ...change }, typing);
  const setPlainField = (field: 'date' | 'location', value: string) => update(current => ({ ...current, [field]: value,
    // Nothing left to be unsure about.
    ...(!value.trim() && current.unconfirmed ? { unconfirmed: { ...current.unconfirmed, [field]: false } } : {}) }), true);
  const setUnconfirmed = (field: 'date' | 'location', value: boolean) => update(current => ({ ...current, unconfirmed: { ...current.unconfirmed, [field]: value } }));

  const addPages = async (files: File[]) => {
    setError(null);
    const failures = await api.addPages(document.id, files);
    if (failures.length) setError(failures.map(failure => `${failure.fileName}: ${d.importErrors[failure.reason]}`));
  };
  const removalError = (reason: unknown, other: string) => reason instanceof PageNotMoved
    ? { only: m.only, unknown: m.unchecked, last: d.lastPage, unsaved: m.moveErrors.unsaved() }[reason.reason as string] ?? other : other;
  const removePage = async (removed: DocumentPage, number: number) => {
    if (!window.confirm(d.removePageConfirm(number))) return;
    const position = document.pages.findIndex(item => item.id === removed.id);
    const removal = api.removePage(document.id, removed.id);
    if (removal) { // it is shown in another document, too
      setError(null);
      setRemovingPage(true);
      try { await removal; }
      catch (reason) { console.error('Could not remove the page', reason); setError([removalError(reason, d.saveFailed)]); return; }
      finally { setRemovingPage(false); }
    }
    if (removed.id === page.id) onPageChange((document.pages[position + 1] || document.pages[position - 1]).id);
  };
  const pageMoved = (target: ArchiveDocument) => {
    const position = document.pages.findIndex(item => item.id === moving!.page.id);
    if (moving!.page.id === page.id) onPageChange((document.pages[position + 1] || document.pages[position - 1]).id);
    setMoving(null);
    setMovedTo(documentTitle(target));
  };
  const reorder = (ids: string[]) => update(current => {
    const byId = new Map(current.pages.map(item => [item.id, item]));
    const moved = ids.flatMap(item => byId.get(item) || []);
    // Pages added while dragging stay at the end.
    return { ...current, pages: [...moved, ...current.pages.filter(item => !ids.includes(item.id))] };
  });

  const describe = () => {
    if (document.description.trim() && !window.confirm(d.replaceDescription)) return;
    const provider = AiService.getCaptionProvider(); // may be changed in Settings meanwhile
    const name = document.name?.trim() || document.pages[0].fileName;
    const named = (entries: Correspondent[]) => entries.map(entry => {
      const person = resolveCorrespondent(entry, directory.index);
      const preferred = person.personId ? normalizePersonName(directory.index.byId.get(person.personId)?.descriptionName || '') : '';
      return { name: person.name, descriptionName: preferred || person.name, unconfirmed: entry.unconfirmed };
    });
    void runAiRequest({
      target: describeTarget, name,
      order: async () => {
        const description = await AiService.analyzeDocument(document.pages.map(item => item.originalUrl), {
          name: document.name, senders: named(document.senders), recipients: named(document.recipients), date: document.date, location: document.location,
          notes: document.notes, unconfirmed: document.unconfirmed, totalPages: document.pages.length,
        }, language, provider);
        if (!description) throw new Error('No analysis data returned');
        return description;
      },
      deliver: (archive, description) => api.saveResult(archive, document.id, null, stored => {
        // Text written meanwhile, here or elsewhere, is the family's own and wins.
        if ((api.get(document.id) || document).description !== document.description) throw new AiResultUnused('edited here');
        if ((stored.description || '') !== (document.description || '') && stored.description !== description) throw new AiResultUnused('edited');
      }, target => (target.description || '') === (document.description || '') ? { ...target, description } : target),
      keep: text => ({ text }),
      explain: (error, language) => AiService.getCaptionErrorMessage(error, language, provider),
    });
  };

  const removeRestored = () => trackWork(async () => {
    const archive = storageService.archiveKey();
    if (!archive || removingRef.current || deletingRef.current || pageRestoring) return;
    if (!window.confirm(d.removeRestoredConfirm(document.pages.indexOf(page) + 1))) return;
    removingRef.current = true;
    setRemovingRestored(true);
    setRemoval(null);
    try {
      await api.saveResult(archive, document.id, null, (stored, reference) => {
        const current = stored.pages.find(item => item.id === page.id);
        if (!current) throw new AiResultUnused('gone');
        // Remove only the version that is shown here, not one made meanwhile on another device.
        if (current.restoredUrl && current.restoredUrl !== reference(page.restoredUrl)) throw new AiResultUnused('newer');
      }, (target, images) => ({ ...target, pages: target.pages.map(item => {
        if (item.id !== page.id) return item;
        const { restoredUrl: _removed, ...original } = item;
        return { ...original, ...images };
      }) }), page.originalUrl);
      setRemoval({ pageId: page.id, done: true });
    } catch (reason) {
      console.error('Could not remove the restored version', reason);
      setRemoval({ pageId: page.id, done: false });
    } finally {
      removingRef.current = false;
      setRemovingRestored(false);
    }
  });

  const rotate = (turns: QuarterTurns) => trackWork(async () => {
    const archive = storageService.archiveKey();
    if (!archive || removingRef.current || deletingRef.current || working) return;
    removingRef.current = true;
    setRotation({ pageId: page.id, state: 'running' });
    setRemoval(null);
    try {
      const [original, restored] = await Promise.all([rotatePicture(page.originalUrl, turns), page.restoredUrl ? rotatePicture(page.restoredUrl, turns) : null]);
      await api.saveResult(archive, document.id, restored, (stored, reference) => {
        const current = stored.pages.find(item => item.id === page.id);
        if (!current) throw new AiResultUnused('gone');
        // Turn only what is shown here, not what another device made meanwhile.
        if (current.originalUrl !== reference(page.originalUrl) || current.restoredUrl !== reference(page.restoredUrl)) throw new AiResultUnused('newer');
      }, (target, images) => ({ ...target, pages: target.pages.map(item => item.id === page.id ? { ...item, ...images } : item) }), restored || original, original);
      setRotation(null);
    } catch (reason) {
      console.error('Could not rotate the page', reason);
      setRotation({ pageId: page.id, state: 'failed' });
    } finally { removingRef.current = false; }
  });

  const remove = async () => {
    if (deletingRef.current || working || !window.confirm(d.deleteConfirm)) return;
    deletingRef.current = true;
    setIsDeleting(true);
    setError(null);
    try { await api.remove(document.id); onClose(); }
    catch (reason) {
      console.error('Could not delete the document', reason);
      setError([reason instanceof PageNotMoved && reason.reason === 'unknown' ? m.maybeDeleted : removalError(reason, d.deleteFailed)]);
      deletingRef.current = false;
      setIsDeleting(false);
    }
  };

  const labelClass = 'text-xs font-bold uppercase tracking-wider text-sepia';
  const inputClass = 'w-full rounded-lg border border-hairline bg-paper text-sm text-ink focus:outline-none focus:ring-2 focus:ring-oxblood';
  const limitNote = d.describeHelp(document.pages.length, AiService.MAX_DOCUMENT_PAGES);

  return (
    <div role="dialog" aria-modal="true" aria-label={d.details} className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-0 animate-in fade-in duration-200 sm:p-4">
      <PhotoNavigation {...navigation} disabled={isDeleting} />
      <div className="flex h-[100dvh] w-full max-w-6xl flex-col overflow-hidden border border-hairline bg-paper shadow-float sm:h-[90vh] md:flex-row">
        <fieldset disabled={isDeleting} className="contents" aria-busy={isDeleting}>
          <div className="rk-plate h-[42%] shrink-0 bg-black md:h-auto md:min-w-0 md:flex-1 md:shrink">
            <DocumentPages {...swipeTargets(navigation, isDeleting)} pages={document.pages} activeId={page.id} onActiveChange={onPageChange} language={language} restoringIds={restoringIds} description={document.name?.trim() || document.description} />
          </div>
          <div className="flex min-h-0 w-full flex-1 flex-col gap-6 overflow-y-auto border-l border-hairline bg-vellum p-4 sm:p-6 md:w-[400px] md:flex-none">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xl font-semibold text-ink">{d.details}</h2>
              <div className="flex items-center gap-1">
                <button type="button" onClick={onView} className="rounded-lg px-3 py-2 text-sm text-oxblood hover:bg-hairline">{t.viewMode}</button>
                <button type="button" onClick={onClose} aria-label={t.close} className="rounded-full p-2 text-ink-soft transition-colors hover:bg-hairline hover:text-ink"><X size={24} /></button>
              </div>
            </div>
            {(api.saveErrors[document.id]?.failed || api.saveErrors[document.id]?.refused) && <p role="alert" className="border border-oxblood bg-paper p-3 text-sm text-oxblood">{api.saveErrors[document.id].refused ? t.noPermission : d.saveFailed}</p>}
            <LostEdits api={api} documentId={document.id} language={language} />
            {api.saveErrors[document.id]?.waiting && <p role="status" className="border border-edge bg-paper p-3 text-sm text-ink">{d.notSaved}</p>}
            {error && <div role="alert" className="border border-oxblood bg-paper p-3 text-sm text-oxblood">{error.map((message, index) => <p key={index}>{message}</p>)}</div>}

            {family && <FamilySuggestionList family={family} suggestions={family.waiting('document', document.id)} language={language} />}

            <div className="space-y-2">
              <label htmlFor={`${id}-name`} className={labelClass}>{d.name}</label>
              <input id={`${id}-name`} type="text" value={document.name || ''} onChange={event => update({ name: event.target.value }, true)} placeholder={d.namePlaceholder} autoComplete="off" className={`${inputClass} px-3 py-2`} />
            </div>

            <EditorSection title={d.pages}>
              <PageOrganizer pages={document.pages} activeId={page.id} onSelect={onPageChange} onReorder={reorder} onRemove={can.remove ? removePage : undefined} onAdd={addPages}
                onMove={can.remove && api.documents.length > 1 ? (item, number) => { setMovedTo(null); setMoving({ page: item, number }); } : undefined}
                adding={api.progress ? `${d.adding} ${Math.min(api.progress.completed + 1, api.progress.total)} / ${api.progress.total}` : null} busyIds={restoringIds} disabled={isDeleting || removingRestored || removingPage || rotating} language={language} />
              {/* The button that was pressed is gone with its page, so the focus comes here. */}
              {movedTo !== null && <p ref={focusOn} tabIndex={-1} role="status" className="border border-edge bg-paper p-3 text-sm text-ink">{m.done(movedTo)}</p>}
            </EditorSection>

            <EditorSection title={d.sectionPeople}>
              {(['senders', 'recipients'] as const).map(field => (
                <CorrespondentField key={field} label={d[field]} value={document[field]} directory={directory} language={language}
                  onChange={change => update(current => ({ ...current, [field]: change(current[field]) }))} />
              ))}
              <p className="text-xs text-ink-soft">{t.choosePersonHint}</p>
            </EditorSection>

            <EditorSection title={t.sectionWhenWhere}>
              <div className="space-y-2">
                <PhotoDateField label={d.date} value={document.date} language={language} onChange={date => setPlainField('date', date)} />
                {document.date && <UnconfirmedCheckbox language={language} field={d.date} checked={Boolean(document.unconfirmed?.date)} onChange={value => setUnconfirmed('date', value)} />}
              </div>
              <div className="space-y-2">
                <label htmlFor={`${id}-location`} className={labelClass}>{t.location}</label>
                <div className="relative">
                  <MapPin className="pointer-events-none absolute left-3 top-2.5 text-ink-soft" size={16} aria-hidden="true" />
                  <input id={`${id}-location`} type="text" value={document.location} onChange={event => setPlainField('location', event.target.value)} list={`${id}-places`} autoComplete="off" className={`${inputClass} py-2 pl-10 pr-3`} />
                </div>
                <datalist id={`${id}-places`}>{locations.map(place => <option key={place} value={place} />)}</datalist>
                {document.location.trim() && <UnconfirmedCheckbox language={language} field={t.location} checked={Boolean(document.unconfirmed?.location)} onChange={value => setUnconfirmed('location', value)} />}
              </div>
            </EditorSection>

            <EditorSection title={t.sectionDescription}>
              <div className="space-y-2">
                <label htmlFor={`${id}-description`} className={labelClass}>{t.description}</label>
                <textarea id={`${id}-description`} value={document.description} onChange={event => update({ description: event.target.value }, true)} className={`${inputClass} min-h-[120px] resize-y p-3`} />
                <button type="button" onClick={describe} disabled={isAnalyzing}
                  className="flex min-h-[36px] w-full items-center justify-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-medium text-ink hover:border-ink-soft disabled:cursor-wait disabled:opacity-60">
                  {isAnalyzing ? <Loader2 className="animate-spin" size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}{isAnalyzing ? t.analyzing : d.describe}
                </button>
                <AiFailure target={describeTarget} language={language} />
                {limitNote && <p className="text-xs text-ink-soft">{limitNote}</p>}
              </div>
              <div className="space-y-2">
                <label htmlFor={`${id}-notes`} className={labelClass}>{t.internalNotes}</label>
                <textarea id={`${id}-notes`} aria-describedby={`${id}-notes-help`} value={document.notes} onChange={event => update({ notes: event.target.value }, true)} className={`${inputClass} min-h-[80px] resize-y p-3`} />
                <p id={`${id}-notes-help`} className="text-xs text-ink-soft">{d.notesHelp}</p>
              </div>
            </EditorSection>

            <EditorSection title={`${d.sectionImage} ${document.pages.indexOf(page) + 1}`}>
              {can.remove && <RotateButtons language={language} onRotate={turns => { void rotate(turns); }} busy={rotating && rotation.pageId === page.id} problem={rotation?.state === 'failed' && rotation.pageId === page.id ? t.rotateFailed : undefined} disabled={working || isDeleting} />}
              <button type="button" onClick={() => onRestore(page, { kind: 'document', notes: restoreNotes, presets: restorePresets })} disabled={pageRestoring || removingRestored || rotating}
                className="flex w-full items-center justify-center gap-2 rounded bg-action px-4 py-3 font-medium text-on-action transition-colors hover:bg-action-hover disabled:cursor-wait disabled:opacity-60">
                {pageRestoring ? <RotateCcw className="animate-spin" size={18} aria-hidden="true" /> : <Wand2 size={18} aria-hidden="true" />}{pageRestoring ? t.restoring : page.restoredUrl ? d.restoreAgain : d.restore}
              </button>
              <AiFailure target={aiTarget('restore', document.id, page.id)} language={language} />
              <p className="text-xs text-ink-soft">{d.restoreHelp}</p>
              <RestoreInstructions language={language} open={restoreOptionsOpen} onToggle={() => setRestoreOptionsOpen(value => !value)}
                notes={restoreNotes} onNotesChange={notes => setInstructions({ ...pageInstructions, notes })}
                presets={restorePresets} onPresetsChange={presets => setInstructions({ ...pageInstructions, presets })}
                disabled={pageRestoring} />
              {page.restoredUrl && <div className="space-y-2">
                <button type="button" onClick={() => { void removeRestored(); }} disabled={pageRestoring || removingRestored || rotating}
                  className="flex min-h-[36px] w-full items-center justify-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-medium text-ink hover:border-ink-soft disabled:cursor-not-allowed disabled:opacity-60">
                  {removingRestored ? <Loader2 className="animate-spin" size={16} aria-hidden="true" /> : <Undo2 size={16} aria-hidden="true" />}{removingRestored ? d.removingRestored : d.removeRestored}
                </button>
                <p className="text-xs text-ink-soft">{d.removeRestoredHint}</p>
              </div>}
              {removal?.pageId === page.id && !removal.done && <p role="alert" className="border border-oxblood bg-paper p-3 text-sm text-oxblood">{d.removeRestoredFailed}</p>}
              {removal?.pageId === page.id && removal.done && !page.restoredUrl && <p role="status" className="border border-edge bg-paper p-3 text-sm text-ink">{d.removeRestoredDone}</p>}
            </EditorSection>

            <HistoryButton family={family} owner={can.managePeople} target={`document:${document.id}`} language={language} className="mt-6" />

            {can.remove && <div className="mt-6 space-y-2 border-t-2 border-dashed border-edge pt-6">
              <button type="button" onClick={remove} disabled={isDeleting || working}
                className="flex min-h-[36px] items-center gap-2 rounded border border-oxblood bg-transparent px-3 text-sm font-medium text-oxblood hover:bg-oxblood hover:text-on-oxblood disabled:cursor-not-allowed disabled:opacity-50">
                {isDeleting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}{isDeleting ? d.deleting : d.delete}
              </button>
              {working && <p className="text-xs text-ink-soft">{d.waitForWork}</p>}
            </div>}
          </div>
        </fieldset>
      </div>
      {moving && <MovePageDialog number={moving.number} documents={api.documents.filter(item => item.id !== document.id)} directory={directory} language={language}
        onMove={to => api.movePage(document.id, moving.page.id, to)} onMoved={pageMoved} onClose={() => setMoving(null)} />}
    </div>
  );
};
