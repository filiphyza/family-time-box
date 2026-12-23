import { useCallback, useMemo, useRef, useState } from 'react';
import type { ArchiveDocument, DocumentPage, FamilyTreePerson } from '../types';
import { ArchiveNotOpenError, storageService } from '../services/storageService';
import { ArchiveFileLostError } from '../services/archiveFolder';
import { AiResultUnused, archiveLoaded } from '../services/aiRequests';
import { isPermissionDenied } from '../services/firebaseApp';
import { prepareDocumentPages } from '../utils/imageUpload';
import { applyDocumentEdit, documentEdit } from '../utils/documentChanges';
import { correspondentRelinker } from '../utils/personDirectory';
import { AppPartError } from '../utils/lazyLoad';
import { trackWork } from '../utils/unsavedWork';
import { useUnsavedInput } from './useUnsavedInput';
import type { ResultChange } from '../services/documentStorage';
import type { UploadProgress } from '../components/UploadZone';

export interface ImportFailure { fileName: string; reason: 'unreadable' | 'full' | 'denied' | 'storage' | 'app' }

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The archive's documents: loading, saving edits as they are typed, and storing their pages. */
export const useDocuments = () => {
  const [documents, setDocuments] = useState<ArchiveDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<null | 'failed' | 'denied' | 'lost'>(null);
  const [saveErrors, setSaveErrors] = useState<Record<string, boolean>>({});
  const [progress, setProgress] = useState<UploadProgress | null>(null); // pages being added, one batch at a time
  const latest = useRef(documents);
  const committed = useRef(new Map<string, ArchiveDocument>()); // what `latest` was edited from: the archive as this page knows it
  const version = useRef(0);
  const loadedArchive = useRef<string | null>(null); // where `latest` was read from; null while it is not all there
  const dirty = useRef(new Map<string, { document: ArchiveDocument; archive: string | null }>());
  const saving = useRef(new Map<string, Promise<void>>());
  const importing = useRef(false);

  const show = (next: ArchiveDocument[]) => { latest.current = next; setDocuments(next); };
  const get = useCallback((id: string) => latest.current.find(document => document.id === id), []);

  const reset = useCallback(() => { ++version.current; loadedArchive.current = null; show([]); setLoadError(null); setSaveErrors({}); setLoading(true); }, []);

  const load = useCallback(async () => {
    const current = ++version.current;
    loadedArchive.current = null;
    setLoading(true);
    try {
      await Promise.all(saving.current.values());
      setSaveErrors({}); // a save that failed since reset(): its edit is no longer on the page
      const archive = storageService.archiveKey(); // reading fails if another one is opened meanwhile
      const loaded = await storageService.loadDocuments();
      if (current === version.current) { show(loaded); committed.current = new Map(loaded.map(document => [document.id, document])); loadedArchive.current = archive; setLoadError(null); }
    } catch (error) {
      if (current !== version.current) return;
      console.error('Failed to load documents', error);
      setLoadError(isPermissionDenied(error) ? 'denied' : error instanceof ArchiveFileLostError ? 'lost' : 'failed');
    } finally { if (current === version.current) setLoading(false); }
  }, []);

  /** After the user confirmed it. Loading again then shows the new list, the old one if it is back, or what is wrong. */
  const replaceLost = useCallback(async () => {
    try { await trackWork(() => storageService.replaceLostDocuments()); }
    catch (error) { console.error('Could not start a new documents list', error); }
    await load();
  }, [load]);

  /** Shows what a save brought from the archive, with everything typed since `sent` on top. */
  const settle = (id: string, sent: ArchiveDocument, saved: ArchiveDocument) => {
    committed.current.set(id, saved);
    if (saved === sent) return;
    const onTop = (mine: ArchiveDocument) => {
      const edit = documentEdit(sent, mine);
      return edit ? applyDocumentEdit(saved, edit) : saved;
    };
    show(latest.current.map(document => document.id === id ? onTop(document) : document));
    const typed = dirty.current.get(id);
    if (typed) dirty.current.set(id, { ...typed, document: onTop(typed.document) });
  };

  // One save at a time per document; edits typed meanwhile are saved together afterwards.
  // `first`, which must not fail, runs before them.
  const flush = (id: string, first?: () => Promise<void>) => {
    if (saving.current.has(id)) return;
    const run = async () => {
      await first?.();
      while (dirty.current.has(id)) {
        const { document, archive } = dirty.current.get(id)!;
        dirty.current.delete(id);
        let failed = false;
        try { settle(id, document, await storageService.saveDocument(document, archive, committed.current.get(id))); }
        catch (error) { console.error('Failed to save document', error); failed = true; }
        if (!dirty.current.has(id)) setSaveErrors(current => ({ ...current, [id]: failed }));
      }
      saving.current.delete(id);
    };
    saving.current.set(id, trackWork(run));
  };

  const update = useCallback((id: string, change: (document: ArchiveDocument) => ArchiveDocument) => {
    const current = get(id);
    if (!current) return;
    const next = change(current);
    if (next === current) return;
    show(latest.current.map(document => document.id === id ? next : document));
    dirty.current.set(id, { document: next, archive: loadedArchive.current });
    flush(id);
  }, [get]);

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
   * saves of this document: one that had started before would write the old pages back.
   */
  const saveResult = async (archive: string, id: string, restored: string | null, check: (stored: ArchiveDocument, reference: (url: string | undefined) => string | undefined) => void, change: ResultChange): Promise<void> => {
    for (;;) {
      await archiveLoaded(archive, () => loadedArchive.current === archive);
      if (saving.current.has(id)) { await saving.current.get(id); continue; }
      try {
        return await new Promise<void>((resolve, reject) => flush(id, () => storageService.saveDocumentResult(archive, id, restored, (stored, reference) => {
          if (!stored) throw new AiResultUnused('gone');
          check(stored, reference);
        }, change).then(images => {
          const known = committed.current.get(id);
          if (known) committed.current.set(id, change(known, images));
          show(latest.current.map(document => document.id === id ? change(document, images) : document));
          const typed = dirty.current.has(id) && get(id);
          if (typed) dirty.current.set(id, { document: typed, archive });
          resolve();
        }).catch(reject)));
      } catch (error) { if (!(error instanceof ArchiveNotOpenError)) throw error; }
    }
  };

  const remove = (id: string): Promise<void> => trackWork(async () => {
    dirty.current.delete(id);
    await saving.current.get(id);
    await storageService.deleteDocument(id);
    show(latest.current.filter(document => document.id !== id));
    setSaveErrors(current => ({ ...current, [id]: false }));
  });

  /** Storage already updated the senders and recipients after a family tree change; show the same. */
  const relink = (previous: FamilyTreePerson[], next: FamilyTreePerson[]) => {
    const person = correspondentRelinker(previous, next);
    const relinked = (document: ArchiveDocument) => ({ ...document, senders: document.senders.map(person), recipients: document.recipients.map(person) });
    for (const [id, document] of committed.current) committed.current.set(id, relinked(document));
    show(latest.current.map(relinked));
  };

  // Edits that failed to save exist only on this page.
  useUnsavedInput(Object.values(saveErrors).some(Boolean));

  const people = useMemo(() => documents.flatMap(document => [...document.senders, ...document.recipients]), [documents]);
  return { documents, people, loading, loadError, saveErrors, progress, get, reset, load, replaceLost, update, create, addPages, saveResult, remove, relink };
};
export type DocumentsApi = ReturnType<typeof useDocuments>;
