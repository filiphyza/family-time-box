import { useEffect, useMemo, useRef, useState } from 'react';
import type { FamilyTreeArchive, FamilyTreeData, FamilyTreeSuggestion } from '../types';
import { storageService } from '../services/storageService';
import { EditRefusedError, NotSentError } from '../services/documentStorage';
import { FamilyTreeError } from '../utils/familyTree';
import { applyTreeEdit, treeEdit, treeEditSummary, type TreeEdit, type TreeEditSummary } from '../utils/treeChanges';
import { holdUnsent, trackWork } from '../utils/unsavedWork';
import { SLOW_MS, useRetry } from './useRetry';

/** An edit that was given up after its dialog had closed. */
export interface LostTreeEdit extends TreeEditSummary { key: string }

/** `waiting`: the archive does not have it yet, and may still refuse it. */
export type TreeSaved = 'stored' | 'waiting';

interface Waiting {
  edit: TreeEdit;
  archive: string | null;
  /** It was sent, but nobody knows whether it arrived: the archive it was made in. */
  seen?: FamilyTreeArchive;
  release: () => void;
  /** Close its dialog, or show there why it was refused. Both do nothing once it is closed. */
  done: (saved: TreeSaved) => void;
  refuse: (error: unknown) => void;
  open: boolean;
}

/**
 * The family tree: what is stored, with the edits of this page that the archive does not have yet on top. `onStored` is
 * told of every change of the stored tree after it was loaded.
 */
export const useFamilyTree = (onStored: (before: FamilyTreeData, after: FamilyTreeData) => void) => {
  const [stored, setStored] = useState<FamilyTreeData | null>(null);
  const [suggestions, setSuggestions] = useState<FamilyTreeSuggestion[]>([]);
  const [edits, setEdits] = useState<TreeEdit[]>([]); // that wait for the archive with their dialog closed
  const [saving, setSaving] = useState(0); // dialogs that wait for their save
  const [lost, setLost] = useState<LostTreeEdit[]>([]);
  const latest = useRef<{ tree: FamilyTreeData; archive: string | null } | null>(null); // null while nothing is loaded
  const queue = useRef<Waiting[]>([]);
  const sending = useRef(false);
  const adopt = useRef(onStored);
  adopt.current = onStored;

  const showEdits = () => setEdits(current => {
    const next = queue.current.filter(entry => !entry.open).map(entry => entry.edit);
    return current.length || next.length ? next : current;
  });
  /** The archive does not answer: the user goes on, with a note that this is not saved yet. */
  const wait = () => { for (const entry of queue.current) entry.done('waiting'); showEdits(); };
  const show = (archive: Partial<FamilyTreeArchive> | undefined) => {
    if (!latest.current) return; // what is being loaded has it already
    if (archive?.suggestions) setSuggestions(archive.suggestions);
    if (!archive?.tree) return;
    const { tree: before } = latest.current;
    latest.current.tree = archive.tree;
    setStored(archive.tree);
    adopt.current(before, archive.tree);
  };

  const reset = () => { latest.current = null; setStored(null); setSuggestions([]); };
  /** Without a list of suggestions, these could not be read: that must not hide the tree. */
  const loaded = (tree: FamilyTreeData, list: FamilyTreeSuggestion[] | null, archive: string | null) => {
    latest.current = { tree, archive };
    // What waits for another archive can only have been given up: leaving that one asked first.
    for (const entry of queue.current) if (entry.archive !== archive) entry.release();
    queue.current = queue.current.filter(entry => entry.archive === archive);
    showEdits(); setStored(tree); setSuggestions(list || []);
    void send();
  };

  // One at a time and in order: a later edit may build on an earlier one.
  const send = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      while (queue.current.length) {
        if (!latest.current) return; // sent as soon as the tree is loaded
        const entry = queue.current[0];
        const cloud = storageService.getSettings().storageType === 'cloud', started = Date.now();
        // Since when the archive has not answered. Not counted while other saves are first, or while it sends a lot.
        let quiet = 0;
        const slow = window.setInterval(() => {
          const since = quiet || (navigator.onLine ? 0 : started);
          if (cloud && since && Date.now() - since > SLOW_MS) wait();
        }, 200);
        try {
          const tree = await trackWork(() => storageService.editFamilyTree(entry.edit, { archive: entry.archive, again: entry.seen, progress: long => { quiet = long ? 0 : Date.now(); } }));
          queue.current.shift();
          show({ tree });
          entry.release(); entry.done('stored');
        } catch (error) {
          if (error instanceof NotSentError) {
            entry.seen = (error as NotSentError<FamilyTreeArchive>).seen ?? entry.seen;
            wait();
            retry.later();
            return;
          }
          console.error('Failed to save the family tree', error);
          queue.current.shift();
          if (error instanceof FamilyTreeError || error instanceof EditRefusedError) show(error.stored as Partial<FamilyTreeArchive> | undefined);
          if (entry.open) entry.refuse(error);
          else setLost(current => [...current, { ...treeEditSummary(entry.edit), key: crypto.randomUUID() }]);
          entry.release();
        } finally { clearInterval(slow); showEdits(); }
        retry.reset();
      }
    } finally { sending.current = false; }
  };
  const retry = useRetry(() => { void send(); });

  /** While a dialog waits, the archive cannot be left. */
  const inDialog = async <T,>(work: Promise<T>): Promise<T> => {
    setSaving(count => count + 1);
    try { return await work; } finally { setSaving(count => count - 1); }
  };

  /**
   * Saves what the user did to turn `before` into `after`. Resolves when it is stored, or when the archive does not
   * answer: then the edit is shown and waits on this page. Which one, it says. Fails when it was refused.
   */
  const save = (after: FamilyTreeData, before: FamilyTreeData): Promise<TreeSaved> => {
    const edit = treeEdit(before, after);
    if (!edit) return Promise.resolve('stored');
    if (!latest.current) return Promise.reject(new Error('The family tree is not loaded.'));
    const { archive } = latest.current;
    return inDialog(new Promise<TreeSaved>((resolve, reject) => {
      const entry: Waiting = {
        edit, archive, release: holdUnsent(), open: true,
        done: saved => { entry.open = false; resolve(saved); }, refuse: error => { entry.open = false; reject(error); },
      };
      queue.current.push(entry);
      if (queue.current.length > 1 && !sending.current) wait(); // behind one that waits already
      void send();
    }));
  };

  /** Confirming applies the suggestions like a manual edit; either way they then leave the list. */
  const handleSuggestions = (chosen: FamilyTreeSuggestion[], confirm: boolean): Promise<void> => inDialog(trackWork(async () => {
    try { show(await storageService.handleTreeSuggestions(chosen.map(item => item.id), confirm, latest.current?.archive)); }
    catch (error) {
      if (error instanceof FamilyTreeError) show(error.stored);
      throw error;
    }
  }));

  /** What the archive has, without the edits that wait; also between two renderings. */
  const storedNow = () => latest.current?.tree ?? null;

  const dismissLost = () => setLost([]);
  // Nothing else says that a change is missing, so leaving asks until the user has dismissed it.
  const anyLost = lost.length > 0;
  useEffect(() => anyLost ? holdUnsent() : undefined, [anyLost]);

  // An edit that no longer fits is reported when it is its turn.
  const shown = useMemo(() => stored && edits.reduce((tree, edit) => { try { return applyTreeEdit(tree, edit); } catch { return tree; } }, stored), [stored, edits]);
  return { stored, shown, suggestions, waiting: edits.length > 0, saving: saving > 0, lost, dismissLost, reset, loaded, save, storedNow, handleSuggestions };
};
