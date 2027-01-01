import React, { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, FileOutput, Loader2, PlusCircle, Trash2 } from 'lucide-react';
import type { DocumentPage, Language } from '../types';
import { documentTranslations } from '../utils/documentTranslations';

interface PageOrganizerProps {
  pages: DocumentPage[];
  activeId: string;
  onSelect: (pageId: string) => void;
  onReorder: (pageIds: string[]) => void;
  onRemove?: (page: DocumentPage, number: number) => void;
  /** To another document; missing when there is none, or for someone who may not. */
  onMove?: (page: DocumentPage, number: number) => void;
  onAdd: (files: File[]) => void;
  adding: string | null; // progress text while pages are being added
  busyIds: ReadonlySet<string>; // pages being restored: they stay until that is done
  disabled?: boolean;
  language: Language;
}

/** Edit mode: the document's pages as small prints to add, remove and put in order. */
export const PageOrganizer: React.FC<PageOrganizerProps> = ({ pages, activeId, onSelect, onReorder, onRemove, onMove, onAdd, adding, busyIds, disabled = false, language }) => {
  const d = documentTranslations[language];
  const input = useRef<HTMLInputElement>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [gap, setGap] = useState<number | null>(null); // the page would land before this position
  const ids = pages.map(page => page.id);

  const move = (id: string, before: number) => {
    const from = ids.indexOf(id);
    const next = ids.filter(item => item !== id);
    next.splice(before > from ? before - 1 : before, 0, id);
    if (next.join() !== ids.join()) onReorder(next);
  };
  const endDrag = () => { setDragged(null); setGap(null); };
  const isFileDrag = (event: React.DragEvent) => event.dataTransfer.types.includes('Files');
  const action = 'flex h-8 flex-1 items-center justify-center text-ink-soft hover:bg-vellum-deep hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent';

  return (
    <div className="space-y-3"
      onDragOver={event => { if (dragged || isFileDrag(event)) event.preventDefault(); }}
      onDrop={event => {
        if (isFileDrag(event)) { event.preventDefault(); if (!adding && !disabled) onAdd([...event.dataTransfer.files]); }
        else if (dragged && gap !== null) { event.preventDefault(); move(dragged, gap); }
        endDrag();
      }}>
      <ol aria-label={d.pages} className="grid grid-cols-3 gap-3">
        {pages.map((page, position) => {
          const number = position + 1;
          return (
            <li key={page.id} draggable={!disabled && pages.length > 1}
              onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', `${d.page} ${number}`); setDragged(page.id); }}
              onDragEnd={endDrag}
              onDragOver={event => {
                if (!dragged) return;
                const box = event.currentTarget.getBoundingClientRect();
                setGap(event.clientX < box.left + box.width / 2 ? position : position + 1);
              }}
              className={`relative flex flex-col border bg-paper ${page.id === activeId ? 'border-oxblood' : 'border-hairline'} ${dragged === page.id ? 'opacity-40' : ''} ${pages.length > 1 && !disabled ? 'cursor-grab active:cursor-grabbing' : ''}`}>
              {dragged && gap === position && <span aria-hidden="true" className="absolute -left-2 inset-y-0 w-1 bg-oxblood" />}
              {dragged && gap === pages.length && number === pages.length && <span aria-hidden="true" className="absolute -right-2 inset-y-0 w-1 bg-oxblood" />}
              <button type="button" onClick={() => onSelect(page.id)} aria-label={`${d.goToPage} ${number}`} aria-current={page.id === activeId ? 'page' : undefined} title={page.fileName}
                className="relative flex h-28 items-center justify-center p-1.5">
                <img src={page.thumbnailUrl} alt="" draggable={false} className="max-h-full max-w-full object-contain" />
                <span className="absolute left-1 top-1 min-w-[1.25rem] border border-hairline bg-paper px-1 text-center text-xs font-semibold tabular-nums text-ink">{number}</span>
                {busyIds.has(page.id) && <Loader2 size={16} className="absolute right-1 top-1 animate-spin text-ink" aria-hidden="true" />}
              </button>
              <div className="flex border-t border-hairline">
                <button type="button" className={action} disabled={position === 0} onClick={() => move(page.id, position - 1)} aria-label={`${d.movePageEarlier}: ${number}`} title={d.movePageEarlier}><ArrowLeft size={14} aria-hidden="true" /></button>
                {onRemove && <button type="button" className={`${action} hover:text-oxblood`} disabled={pages.length === 1 || busyIds.has(page.id)} onClick={() => onRemove(page, number)}
                  aria-label={`${d.removePage}: ${number}`} title={pages.length === 1 ? d.lastPage : d.removePage}><Trash2 size={14} aria-hidden="true" /></button>}
                {onMove && <button type="button" className={action} disabled={disabled || pages.length === 1 || busyIds.has(page.id)} onClick={() => onMove(page, number)}
                  aria-label={`${d.movePage}: ${number}`} title={pages.length === 1 ? d.lastPage : d.movePage}><FileOutput size={14} aria-hidden="true" /></button>}
                <button type="button" className={action} disabled={position === pages.length - 1} onClick={() => move(page.id, position + 2)} aria-label={`${d.movePageLater}: ${number}`} title={d.movePageLater}><ArrowRight size={14} aria-hidden="true" /></button>
              </div>
            </li>
          );
        })}
      </ol>
      {pages.length > 1 && <p className="text-xs text-ink-soft">{d.pagesHelp}</p>}
      <input ref={input} type="file" multiple accept="image/*,.tif,.tiff,image/tiff,image/x-tiff" className="hidden" aria-label={d.addPages}
        onChange={event => { const files = [...(event.target.files || [])]; event.target.value = ''; if (files.length) onAdd(files); }} />
      <button type="button" disabled={Boolean(adding)} onClick={() => input.current?.click()}
        className="flex min-h-[36px] w-full items-center justify-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-medium text-ink hover:border-ink-soft disabled:cursor-wait disabled:opacity-60">
        {adding ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <PlusCircle size={16} aria-hidden="true" />}
        <span role={adding ? 'status' : undefined}>{adding || d.addPages}</span>
      </button>
    </div>
  );
};
