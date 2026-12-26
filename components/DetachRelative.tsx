import React, { useLayoutEffect, useRef, useState } from 'react';
import { Unlink, X } from 'lucide-react';
import type { FamilyTreeFamily, Language } from '../types';
import { translations } from '../utils/translations';
import { personError } from './PersonDetailsEditor';

/** The link that is wrong: this child of this parent. */
export interface FamilyLink { familyId: string; childId: string; parentId: string }

interface Props {
  link: FamilyLink;
  family: FamilyTreeFamily;
  labelOf: (personId: string) => string;
  language: Language;
  onDetach: (personId: string) => Promise<void>;
  onClose: () => void;
}

/**
 * Takes a child or a parent out of their family. A couple shares its children, so with two parents the
 * user says which of the two does not belong there; nothing is chosen for them.
 */
export const DetachRelative: React.FC<Props> = ({ link: { childId, parentId }, family, labelOf, language, onDetach, onClose }) => {
  const t = translations[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const other = family.parentIds.find(id => id !== parentId);
  const [detached, setDetached] = useState<string | null>(other ? null : childId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  const names: Record<string, string> = {
    child: labelOf(childId), parent: labelOf(parentId), other: labelOf(other || ''),
    parents: family.parentIds.map(labelOf).join(' & '), children: family.childIds.map(labelOf).join(', '),
  };
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_, key: string) => names[key]);
  const options = other ? [
    { id: childId, title: t.treeDetachChild, effect: family.childIds.length > 1 ? t.treeDetachChildEffect : '' },
    { id: parentId, title: t.treeDetachParent, effect: t.treeDetachParentEffect },
  ] : [];
  return <dialog ref={dialog} className="ft-dialog ft-detach-dialog" aria-labelledby="tree-detach-title" aria-describedby="tree-detach-note" onCancel={event => { event.preventDefault(); if (!lock.current) onClose(); }}>
    <div className="ft-dialog-header"><h2 id="tree-detach-title">{t.treeDetachTitle}</h2><button type="button" aria-label={t.close} disabled={saving} onClick={onClose}><X size={20} /></button></div>
    <form onSubmit={async event => {
      event.preventDefault();
      if (lock.current || !detached) return;
      lock.current = true; setSaving(true); setError(null);
      try { await onDetach(detached); onClose(); }
      catch (cause) { setError(personError(cause, language)); }
      finally { lock.current = false; setSaving(false); }
    }}>
      {other ? <fieldset disabled={saving} className="ft-detach-options">
        <legend>{t.treeDetachQuestion}</legend>
        {options.map(({ id, title, effect }) => <label key={id}>
          <input type="radio" name="detached" required checked={detached === id} onChange={() => setDetached(id)} />
          <span><strong>{fill(title)}</strong>{effect && <small>{fill(effect)}</small>}</span>
        </label>)}
      </fieldset> : <p className="ft-detach-single">{fill(t.treeDetachSingle)}</p>}
      <p id="tree-detach-note" className="ft-edit-help">{t.treeDetachNote}</p>
      {error && <p role="alert" className="ft-error">{error}</p>}
      {saving && <p role="status">{t.treeSaving}</p>}
      <div className="ft-edit-buttons">
        <button type="button" className="ft-cancel" disabled={saving} onClick={onClose}>{t.treeCancel}</button>
        <button type="submit" className="ft-action ft-action-danger" disabled={saving || !detached}><Unlink size={15} aria-hidden="true" />{t.treeDetach}</button>
      </div>
    </form>
  </dialog>;
};
