import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ArchiveDocument, DocumentPage, FamilyTreePerson } from '../types';
import { ArchiveNotOpenError, storageService } from '../services/storageService';
import { ArchiveFileLostError } from '../services/archiveFolder';
import { AiResultUnused, archiveLoaded } from '../services/aiRequests';
import { isPermissionDenied } from '../services/firebaseApp';
import { isRefused } from '../services/members';
import { prepareDocumentPages } from '../utils/imageUpload';
import { applyDocumentEdit, documentEdit, lostChange, withListsOf, type LostChange } from '../utils/documentChanges';
import { documentRelinker } from '../utils/personDirectory';
import { AppPartError } from '../utils/lazyLoad';
import { isTyping, saveTyped, saveWhenLeft } from '../utils/typedText';
import { holdUnsent, trackWork } from '../utils/unsavedWork';
import { EditRefusedError, NotSentError, PageNotMoved, type ResultChange } from '../services/documentStorage';
import type { ShowStored } from '../services/movePage';
import { SLOW_MS, useRetry } from './useRetry';
import type { UploadProgress } from '../components/UploadZone';

export interface ImportFailure { fileName: string; reason: 'unreadable' | 'full' | 'denied' | 'storage' | 'app' }

/**
 * What is wrong with the edits of a document. `failed`: they are on this page only, until a later save. `waiting`: they
 * are saved as soon as the archive answers. `refused`: the user may not make them, or not any more.
 */
export interface SaveProblems { failed?: boolean; waiting?: boolean; refused?: boolean }
/** An edit that was given up; the pages and people are shown as stored again. */
export interface LostEdit extends LostChange { key: string; documentId: string; name: string }
export const documentTitle = (document: ArchiveDocument): string => document.name?.trim() || document.description.trim().slice(0, 80) || document.pages[0]?.fileName || '';

/** What was edited in `mine` since `from`, made in `onto`. */
const rebase = (from: ArchiveDocument, mine: ArchiveDocument, onto: ArchiveDocument) => {
  const edit = documentEdit(from, mine);
  return edit ? applyDocumentEdit(onto, edit) : onto;
};

const typedKey = (id: string) => `document:${id}`;
const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The archive's documents: loading, saving edits, and storing their pages. */
export const useDocuments = () => {
  const [documents, setDocuments] = useState<ArchiveDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<null | 'failed' | 'denied' | 'lost'>(null);
  const [saveErrors, setSaveErrors] = useState<Record<string, SaveProblems>>({});
  const [lostEdits, setLostEdits] = useState<LostEdit[]>([]);
  const [progress, setProgress] = useState<UploadProgress | null>(null); // pages being added, one batch at a time
  const latest = useRef(documents);
  const committed = useRef(new Map<string, ArchiveDocument>()); // what `latest` was edited from: the archive as this page knows it
  const version = useRef(0);
  const loadedArchive = useRef<string | null>(null); // where `latest` was read from; null while it is not all there
  const dirty = useRef(new Map<string, { document: ArchiveDocument; archive: string | null }>());
  const saving = useRef(new Map<string, Promise<void>>());
  const unsent = useRef(new Map<string, { document: ArchiveDocument; archive: string | null }>()); // waiting for an answer
  /** Edits of lists that were sent, but nobody knows whether they arrived. `seen` is the stored record they were made in. */
  const uncertain = useRef(new Map<string, { document: ArchiveDocument; seen: ArchiveDocument }>());
  const holds = useRef(new Map<string, () => void>()); // for every document whose edits are not all in the archive
  const failures = useRef(new Map<string, unknown>()); // why the last save did not go through
  const busyLoading = useRef(false);
  const importing = useRef(false);

  const show = (next: ArchiveDocument[]) => { latest.current = next; setDocuments(next); };
  const get = useCallback((id: string) => latest.current.find(document => document.id === id), []);

  const mark = (id: string, problems: SaveProblems) => setSaveErrors((current): Record<string, SaveProblems> =>
    Object.entries(problems).every(([key, value]) => Boolean(current[id]?.[key as keyof SaveProblems]) === value) ? current : { ...current, [id]: { ...current[id], ...problems } });
  /** The page no longer has edits of the document that the archive does not. */
  const release = (id: string) => { unsent.current.delete(id); uncertain.current.delete(id); holds.current.get(id)?.(); holds.current.delete(id); };
  /** The same change in every copy of a document that this page keeps apart from `latest`. */
  const changeCopies = (id: string, change: (document: ArchiveDocument) => ArchiveDocument) => {
    const copy = committed.current.get(id), sent = uncertain.current.get(id), waiting = unsent.current.get(id);
    if (copy) committed.current.set(id, change(copy));
    if (sent) uncertain.current.set(id, { ...sent, document: change(sent.document) });
    if (waiting) unsent.current.set(id, { ...waiting, document: change(waiting.document) });
  };

  /** Shows a change that is in the archive already, without saving it or anything else. */
  const showStored = (id: string, change: (document: ArchiveDocument) => ArchiveDocument) => {
    changeCopies(id, change);
    show(latest.current.map(document => document.id === id ? change(document) : document));
    const typed = dirty.current.get(id), shown = get(id);
    if (typed && shown) dirty.current.set(id, { ...typed, document: shown });
  };

  const reset = useCallback(() => {
    // Edits that wait are shown again when the same archive has been loaded.
    for (const [id, waiting] of unsent.current) unsent.current.set(id, { ...waiting, document: get(id) ?? waiting.document });
    ++version.current; loadedArchive.current = null; show([]); setLoadError(null); setLoading(true); }, []);

  const load = useCallback(async () => {
    const current = ++version.current;
    busyLoading.current = true;
    loadedArchive.current = null;
    setLoading(true);
    try {
      await Promise.all(saving.current.values());
      // Edits whose save failed are no longer on the page; what waits for an answer is.
      for (const id of [...holds.current.keys()]) if (!unsent.current.has(id)) release(id);
      setSaveErrors(problems => Object.fromEntries(Object.entries<SaveProblems>(problems).map(([id, problem]) => [id, { ...problem, failed: false }])));
      const archive = storageService.archiveKey(); // reading fails if another one is opened meanwhile
      const loaded = await storageService.loadDocuments();
      if (current === version.current) {
        const before = committed.current;
        committed.current = new Map(loaded.map(document => [document.id, document]));
        for (const [id, waiting] of [...unsent.current]) {
          const base = before.get(id), stored = committed.current.get(id);
          if (waiting.archive !== archive || !base || !stored) { release(id); mark(id, { waiting: false }); continue; }
          unsent.current.set(id, { ...waiting, document: rebase(base, waiting.document, stored) });
          const sent = uncertain.current.get(id);
          if (sent) uncertain.current.set(id, { ...sent, document: rebase(base, sent.document, stored) });
        }
        show(loaded.map(document => unsent.current.get(document.id)?.document ?? document));
        loadedArchive.current = archive;
        setLoadError(null);
      }
    } catch (error) {
      if (current !== version.current) return;
      console.error('Failed to load documents', error);
      setLoadError(isPermissionDenied(error) ? 'denied' : error instanceof ArchiveFileLostError ? 'lost' : 'failed');
    } finally { if (current === version.current) { busyLoading.current = false; setLoading(false); } }
  }, []);

  /** After the user confirmed it. Loading again then shows the new list, the old one if it is back, or what is wrong. */
  const replaceLost = useCallback(async () => {
    try { await trackWork(() => storageService.replaceLostDocuments()); }
    catch (error) { console.error('Could not start a new documents list', error); }
    await load();
  }, [load]);

  /** Shows what a save brought from the archive, with everything edited since `sent` on top. Returns `mine` treated the same way. */
  const settle = (id: string, sent: ArchiveDocument, saved: ArchiveDocument, mine: ArchiveDocument): ArchiveDocument => {
    committed.current.set(id, saved);
    if (saved === sent) return mine;
    show(latest.current.map(document => document.id === id ? rebase(sent, document, saved) : document));
    const typed = dirty.current.get(id);
    if (typed) dirty.current.set(id, { ...typed, document: rebase(sent, typed.document, saved) });
    return rebase(sent, mine, saved);
  };

  /**
   * Saves what `mine` has and the archive has not: the fields first, then the pages and people. Each on its own, so that
   * one that waits or is refused never takes the other with it, or makes it look saved.
   */
  const saveEdits = async (id: string, mine: ArchiveDocument, archive: string | null) => {
    const problems: SaveProblems = { failed: false, waiting: false, refused: false };
    failures.current.delete(id);
    // Each save on its own: steady typing on a slow connection is not an archive that does not answer.
    const save = async (target: ArchiveDocument, base: ArchiveDocument, again?: ArchiveDocument) => {
      let slow = false;
      // Behind a page that is being stored it only waits for its turn.
      const timer = window.setInterval(() => { if (!importing.current) { slow = true; mark(id, { waiting: true }); } }, SLOW_MS);
      try {
        const saved = await storageService.saveDocument(target, archive, base, again);
        if (slow && !unsent.current.has(id)) mark(id, { waiting: false });
        return saved;
      } finally { clearInterval(timer); }
    };
    const parts = uncertain.current.has(id) ? ['fields', 'again', 'lists'] as const : ['fields', 'lists'] as const;
    for (const part of parts) {
      const base = committed.current.get(id);
      if (!base) { problems.failed = true; break; }
      // An edit that may have arrived is asked about exactly as it was sent, before later ones build on it.
      const sent = part === 'again' ? uncertain.current.get(id)! : undefined;
      const target = part === 'fields' ? withListsOf(mine, base) : withListsOf(base, sent?.document ?? mine);
      try {
        if (documentEdit(base, target)) mine = settle(id, target, await save(target, base, sent?.seen), mine);
        if (part === 'again') uncertain.current.delete(id);
      } catch (error) {
        console.error('Failed to save document', error);
        failures.current.set(id, error);
        if (isRefused(error)) problems.refused = true;
        if (error instanceof NotSentError) {
          problems.waiting = true;
          if (error.seen) uncertain.current.set(id, { document: target, seen: error.seen });
          break;
        }
        if (error instanceof EditRefusedError) {
          const stored = error.saved ?? base, lost = lostChange(stored, documentEdit(base, target)!);
          if (lost) setLostEdits(current => [...current, { ...lost, key: crypto.randomUUID(), documentId: id, name: documentTitle(mine) }]);
          uncertain.current.delete(id);
          mine = settle(id, target, stored, mine);
        } else problems.failed = true;
      }
    }
    return { mine, problems };
  };

  // One save at a time per document; edits typed meanwhile are saved together afterwards.
  // `first`, which must not fail, runs before them.
  const flush = (id: string, first?: () => Promise<void>) => {
    if (saving.current.has(id)) return;
    const run = async () => {
      await first?.();
      const due = () => dirty.current.has(id) && !isTyping(typedKey(id)); // what is being typed waits until the field is left
      while (due()) {
        const { document, archive } = dirty.current.get(id)!;
        dirty.current.delete(id);
        const { mine, problems } = await saveEdits(id, document, archive);
        mark(id, problems); // also while the user goes on typing
        if (problems.waiting) unsent.current.set(id, { document: mine, archive });
        else unsent.current.delete(id);
        if (due()) continue;
        if (problems.waiting) retry.later();
        else if (!problems.failed) { release(id); retry.reset(); }
      }
      saving.current.delete(id);
    };
    saving.current.set(id, trackWork(run));
  };

  const retry = useRetry(() => {
    if (!unsent.current.size) return;
    // What is being loaded may be older than what would be saved now.
    if (busyLoading.current) { retry.later(); return; }
    for (const [id, { document, archive }] of unsent.current) {
      if (!dirty.current.has(id)) dirty.current.set(id, { document: get(id) ?? document, archive });
      if (isTyping(typedKey(id))) saveTyped(); // what waited is not held up by a field somebody is still in
      else flush(id);
    }
  });

  /** `typing`: the page shows it at once, but it is saved when the field is left. */
  const update = useCallback((id: string, change: (document: ArchiveDocument) => ArchiveDocument, typing = false) => {
    if (!typing) saveTyped();
    const current = get(id);
    if (!current) return;
    const next = change(current);
    if (next === current) return;
    show(latest.current.map(document => document.id === id ? next : document));
    dirty.current.set(id, { document: next, archive: loadedArchive.current });
    const save = () => {
      if (!dirty.current.has(id)) return;
      if (!holds.current.has(id)) holds.current.set(id, holdUnsent());
      flush(id);
    };
    if (typing) saveWhenLeft(typedKey(id), save); else save();
  }, [get]);

  /** Like `update`, for changes that are not typed: done when the archive has it, and fails while it does not. */
  const updateStored = async (id: string, change: (document: ArchiveDocument) => ArchiveDocument): Promise<void> => {
    update(id, change);
    await saving.current.get(id);
    if (!get(id) || failures.current.has(id) || holds.current.has(id)) throw new Error('The document is not saved.', { cause: failures.current.get(id) });
  };

  /** Stores every readable page of the files, in file-name order, and hands each one over as it is ready. */
  const storePages = async (documentId: string, files: File[], onPage: (page: DocumentPage) => void): Promise<ImportFailure[]> => {
    const failures: ImportFailure[] = [];
    const sorted = [...files].sort((a, b) => naturalOrder.compare(a.name, b.name));
    let saved = 0;
    for (const [index, file] of sorted.entries()) {
      let stage: 'reading' | 'saving' = 'reading';
      const report = (phase: UploadProgress['phase'], completed = index) => setProgress({ total: sorted.length, completed, saved, failed: failures.length, currentFile: file.name, phase });
      report('reading');
      try {
        for await (const prepared of prepareDocumentPages(file, phase => report(phase))) {
          // An unreadable image is found out before anything is stored.
          const probe = new Image();
          probe.src = prepared.dataUrl;
          await probe.decode();
          stage = 'saving';
          report('saving');
          onPage(await storageService.storeDocumentPage(documentId, prepared.dataUrl, prepared.fileName));
          stage = 'reading';
        }
        saved++;
      } catch (error) {
        console.error('Could not add a document page', file.name, error);
        const name = (error as { name?: string })?.name;
        failures.push({ fileName: file.name, reason: error instanceof AppPartError ? 'app' : stage === 'reading' ? 'unreadable' : name === 'QuotaExceededError' ? 'full'
          : name === 'NotAllowedError' || name === 'SecurityError' || isPermissionDenied(error) ? 'denied' : 'storage' });
      }
      report('saving', index + 1);
    }
    return failures;
  };

  /** One new document from the files; `id` is null when none of them could be used. */
  const create = (files: File[]): Promise<{ id: string | null; failures: ImportFailure[] }> => trackWork(async () => {
    if (importing.current || !files.length) return { id: null, failures: [] };
    importing.current = true;
    const archive = version.current;
    try {
      const id = crypto.randomUUID();
      const pages: DocumentPage[] = [];
      const failures = await storePages(id, files, page => pages.push(page));
      if (!pages.length) return { id: null, failures };
      const document: ArchiveDocument = { id, name: '', pages, uploadDate: Date.now(), senders: [], recipients: [], date: '', location: '', description: '', notes: '' };
      try { await storageService.saveDocument(document); }
      catch (error) {
        console.error('Could not save the new document', error);
        return { id: null, failures: [...failures, { fileName: pages[0].fileName, reason: isPermissionDenied(error) ? 'denied' : 'storage' }] };
      }
      if (archive !== version.current) return { id: null, failures };
      committed.current.set(id, document);
      show([document, ...latest.current]);
      return { id, failures };
    } finally { importing.current = false; setProgress(null); }
  });

  const addPages = (id: string, files: File[]): Promise<ImportFailure[]> => trackWork(async () => {
    if (importing.current || !files.length) return [];
    importing.current = true;
    try { return await storePages(id, files, page => update(id, document => ({ ...document, pages: [...document.pages, page] }))); }
    finally { importing.current = false; setProgress(null); }
  });

  /**
   * Puts an AI result into the stored document, changing nothing else there, and shows it. It takes its turn with the
   * saves of this document: one that had started before would write the old pages back. `shown`: see saveDocumentResult.
   */
  const saveResult = async (archive: string, id: string, restored: string | null, check: (stored: ArchiveDocument, reference: (url: string | undefined) => string | undefined) => void, change: ResultChange, shown?: string, original?: string): Promise<void> => {
    for (;;) {
      await archiveLoaded(archive, () => loadedArchive.current === archive);
      if (saving.current.has(id)) { await saving.current.get(id); continue; }
      try {
        return await new Promise<void>((resolve, reject) => flush(id, () => storageService.saveDocumentResult(archive, id, restored, (stored, reference) => {
          if (!stored) throw new AiResultUnused('gone');
          check(stored, reference);
        }, change, shown, original).then(images => {
          showStored(id, document => change(document, images));
          resolve();
        }).catch(reject)));
      } catch (error) { if (!(error instanceof ArchiveNotOpenError)) throw error; }
    }
  };

  /** The document is gone; so is everything this page keeps about it. */
  const forget = (id: string) => {
    dirty.current.delete(id);
    release(id);
    show(latest.current.filter(document => document.id !== id));
    setSaveErrors(({ [id]: _, ...rest }) => rest);
    setLostEdits(current => current.filter(lost => lost.documentId !== id));
  };

  /** Runs `work` between the saves of these documents, and saves nothing else. The first one is open. `show`: see ShowStored. */
  const inTurn = async (ids: string[], work: (show: ShowStored) => Promise<void>) => {
    const saves = () => ids.flatMap(id => saving.current.get(id) ?? []);
    // A save can wait for a connection for as long as there is none.
    const tooLong = new Promise<never>((_, reject) => { window.setTimeout(() => reject(new PageNotMoved('unsaved')), 3 * SLOW_MS); });
    tooLong.catch(() => {});
    while (saves().length) await Promise.race([Promise.all(saves()), tooLong]);
    const done = work((id, stored) => {
      const base = committed.current.get(id);
      if (!ids.includes(id) && saving.current.has(id)) return; // that save goes by what it knew
      if (stored && base) showStored(id, document => rebase(base, document, stored));
      else if (!stored && id !== ids[0]) forget(id);
    });
    for (const id of ids) flush(id, () => done.catch(() => {}));
    await done;
  };
  const refuseUnsaved = (ids: string[]) => { if (ids.some(id => holds.current.has(id))) throw new PageNotMoved('unsaved'); };
  const showing = (id: string, pageIds: string[]) => latest.current.filter(document => document.id !== id && document.pages.some(page => pageIds.includes(page.id))).map(document => document.id);

  /** Moves a stored page to the end of another document. After a failure, doing it again never adds it twice. */
  const movePage = (from: string, pageId: string, to: string): Promise<void> => trackWork(() => inTurn([from, to], async show => {
    refuseUnsaved([from, to]);
    await storageService.workOnPages(loadedArchive.current, (tools, store) => tools.movePage(store, from, pageId, to, show));
  }));

  /** Removes a page. One that is shown in another document as well is removed only while that one is stored: then it returns the work. */
  const removePage = (id: string, pageId: string): Promise<void> | null => {
    const others = showing(id, [pageId]);
    if (others.length) return trackWork(() => inTurn([id, ...others], async show => {
      refuseUnsaved([id]);
      await storageService.workOnPages(loadedArchive.current, (tools, store) => tools.removeCopy(store, id, pageId, others, show));
    }));
    update(id, current => current.pages.length > 1 ? { ...current, pages: current.pages.filter(page => page.id !== pageId) } : current);
    return null;
  };

  const remove = (id: string): Promise<void> => trackWork(async () => {
    dirty.current.delete(id);
    await saving.current.get(id);
    await inTurn([id, ...showing(id, get(id)?.pages.map(page => page.id) ?? [])], show =>
      storageService.deleteDocument(id, loadedArchive.current, latest.current.filter(document => document.id !== id), show));
    forget(id);
  });

  /** Storage already updated the senders and recipients after a family tree change; show the same. */
  const relink = (previous: FamilyTreePerson[], next: FamilyTreePerson[]) => {
    const relinked = documentRelinker(previous, next);
    for (const id of committed.current.keys()) changeCopies(id, relinked);
    show(latest.current.map(relinked));
  };

  const dismissLost = (keys: string[]) => setLostEdits(current => current.filter(lost => !keys.includes(lost.key)));
  // Nothing else says that a change is missing, so leaving asks until the user has dismissed it.
  const anyLost = lostEdits.length > 0;
  useEffect(() => anyLost ? holdUnsent() : undefined, [anyLost]);

  const people = useMemo(() => documents.flatMap(document => [...document.senders, ...document.recipients]), [documents]);
  return { documents, people, loading, loadError, saveErrors, lostEdits, dismissLost, progress, get, reset, load, replaceLost, update, updateStored, create, addPages, movePage, removePage, saveResult, remove, relink };
};
export type DocumentsApi = ReturnType<typeof useDocuments>;
