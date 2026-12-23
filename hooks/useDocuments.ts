import { useCallback, useMemo, useRef, useState } from 'react';
import type { ArchiveDocument, DocumentPage, FamilyTreePerson } from '../types';
import { storageService } from '../services/storageService';
import { isPermissionDenied } from '../services/firebaseApp';
import { prepareDocumentPages } from '../utils/imageUpload';
import { correspondentRelinker } from '../utils/personDirectory';
import { AppPartError } from '../utils/lazyLoad';
import { AiResultUnused, archiveLoaded } from '../services/aiRequests';
import { trackWork } from '../utils/unsavedWork';
import { useUnsavedInput } from './useUnsavedInput';
import type { UploadProgress } from '../components/UploadZone';

export interface ImportFailure { fileName: string; reason: 'unreadable' | 'full' | 'denied' | 'storage' | 'app' }

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The archive's documents: loading, saving edits as they are typed, and storing their pages. */
export const useDocuments = () => {
  const [documents, setDocuments] = useState<ArchiveDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<null | 'failed' | 'denied'>(null);
  const [saveErrors, setSaveErrors] = useState<Record<string, boolean>>({});
  const [progress, setProgress] = useState<UploadProgress | null>(null); // pages being added, one batch at a time
  const latest = useRef(documents);
  const version = useRef(0);
  const loaded = useRef(false); // whether `latest` is the archive's
  const dirty = useRef(new Map<string, ArchiveDocument>());
  const saving = useRef(new Map<string, Promise<boolean>>());
  const importing = useRef(false);

  const show = (next: ArchiveDocument[]) => { latest.current = next; setDocuments(next); };
  const get = useCallback((id: string) => latest.current.find(document => document.id === id), []);

  const reset = useCallback(() => { ++version.current; loaded.current = false; show([]); setLoadError(null); setSaveErrors({}); setLoading(true); }, []);

  const load = useCallback(async () => {
    const current = ++version.current;
    loaded.current = false;
    setLoading(true);
    try {
      await Promise.all(saving.current.values());
      setSaveErrors({}); // a save that failed since reset(): its edit is no longer on the page
      const stored = await storageService.loadDocuments();
      if (current === version.current) { show(stored); loaded.current = true; setLoadError(null); }
    } catch (error) {
      if (current !== version.current) return;
      console.error('Failed to load documents', error);
      setLoadError(isPermissionDenied(error) ? 'denied' : 'failed');
    } finally { if (current === version.current) setLoading(false); }
  }, []);

  // One save at a time per document; edits typed meanwhile are saved together afterwards.
  const flush = (id: string): Promise<boolean> => {
    const running = saving.current.get(id);
    if (running) return running;
    const run = async () => {
      let failed = false;
      while (dirty.current.has(id)) {
        const document = dirty.current.get(id)!;
        dirty.current.delete(id);
        failed = false;
        try { await storageService.saveDocument(document); }
        catch (error) { console.error('Failed to save document', error); failed = true; }
        if (!dirty.current.has(id)) setSaveErrors(current => ({ ...current, [id]: failed }));
      }
      saving.current.delete(id);
      return !failed;
    };
    const saved = trackWork(run);
    saving.current.set(id, saved);
    return saved;
  };

  /** Resolves to whether everything about the document is saved. */
  const update = useCallback((id: string, change: (document: ArchiveDocument) => ArchiveDocument): Promise<boolean> => {
    const current = get(id);
    const next = current && change(current);
    if (!next || next === current) return Promise.resolve(true);
    show(latest.current.map(document => document.id === id ? next : document));
    dirty.current.set(id, next);
    return flush(id);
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

  /** The document an AI result is for, once its archive is loaded. Throws when there is none any more. */
  const awaitDocument = async (archive: string, id: string): Promise<ArchiveDocument> => {
    await archiveLoaded(archive, () => loaded.current);
    const document = get(id);
    if (!document) throw new AiResultUnused('gone');
    return document;
  };

  /** Stores a restored page. The archive may be loaded again meanwhile; then the page is stored once more. */
  const setRestored = async (archive: string, id: string, pageId: string, dataUrl: string): Promise<{ saved: Promise<boolean> }> => {
    for (;;) {
      if (!(await awaitDocument(archive, id)).pages.some(page => page.id === pageId)) throw new AiResultUnused('gone');
      const started = version.current;
      let restored: Partial<DocumentPage>;
      try { restored = await storageService.storeRestoredPage(id, pageId, dataUrl); }
      catch (error) {
        if (started !== version.current) continue;
        console.error('Could not save the restored page', error);
        throw new AiResultUnused('unsaved');
      }
      if (started === version.current && get(id)?.pages.some(page => page.id === pageId)) {
        return { saved: update(id, document => ({ ...document, pages: document.pages.map(page => page.id === pageId ? { ...page, ...restored } : page) })) };
      }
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
    show(latest.current.map(document => ({ ...document, senders: document.senders.map(person), recipients: document.recipients.map(person) })));
  };

  // Edits that failed to save exist only on this page.
  useUnsavedInput(Object.values(saveErrors).some(Boolean));

  const people = useMemo(() => documents.flatMap(document => [...document.senders, ...document.recipients]), [documents]);
  return { documents, people, loading, loadError, saveErrors, progress, get, reset, load, update, create, addPages, awaitDocument, setRestored, remove, relink };
};
export type DocumentsApi = ReturnType<typeof useDocuments>;
