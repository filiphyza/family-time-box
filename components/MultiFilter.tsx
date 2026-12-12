import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, type LucideIcon } from 'lucide-react';

interface MultiFilterProps {
  label: string; // shown when nothing is chosen, e.g. "All people"; also the control's accessible name
  options: string[];
  selected: string[];
  onChange: (selected: string[]) => void;
  icon: LucideIcon;
  clearLabel: string;
  emptyLabel: string; // shown in the list when there is nothing to choose
  // Optional shortcuts above the options: each ticks all of its members at once (members are option values).
  groups?: { label: string; members: string[] }[];
  groupsLabel?: string; // heading over the groups
  optionsLabel?: string; // heading over the options, shown when there are groups
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && b.every(value => a.includes(value));

/** A toolbar filter that takes several values: a button summarising the choice, and a checklist below it. */
export const MultiFilter: React.FC<MultiFilterProps> = ({ label, options, selected, onChange, icon: Icon, clearLabel, emptyLabel, groups = [], groupsLabel, optionsLabel }) => {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const listId = useId();
  // A choice that is exactly one group is summarised by the group's name.
  const matchingGroup = selected.length > 1 ? groups.find(group => sameSet(selected, group.members)) : undefined;
  const summary = selected.length === 0 ? label : matchingGroup ? matchingGroup.label : selected.length === 1 ? selected[0] : `${selected[0]} +${selected.length - 1}`;

  // Close on a click elsewhere or Escape (focus returns to the button).
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { const target = event.target as Node; if (!root.current?.contains(target) && !panel.current?.contains(target)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>('button')?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey, true); };
  }, [open]);

  // The toolbar clips its own box (for its slice of the painting), so the list opens at page level, under the button.
  useLayoutEffect(() => {
    if (!open) return;
    const button = root.current!.querySelector('button')!;
    const measure = () => {
      const box = button.getBoundingClientRect();
      const width = Math.max(box.width, window.innerWidth >= 1024 ? 260 : box.width);
      setPlace({ left: Math.min(box.left, window.innerWidth - width - 8), top: box.bottom + 4, width });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [open]);

  const toggleGroup = (members: string[]) => onChange(members.every(member => selected.includes(member))
    ? selected.filter(value => !members.includes(value))
    : [...selected, ...members.filter(member => !selected.includes(member))]);
  const heading = 'px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-[.06em] text-ink-soft';
  const toggle = (option: string) => onChange(selected.includes(option) ? selected.filter(value => value !== option) : [...selected, option]);

  return (
    <div ref={root} className="relative w-full lg:w-auto">
      <button type="button" aria-label={label} aria-expanded={open} aria-controls={listId} onClick={() => setOpen(value => !value)}
        title={selected.length > 1 ? selected.join(', ') : undefined}
        className={`flex h-10 w-full items-center gap-2 rounded border bg-paper pl-3 pr-2.5 text-left text-sm text-ink focus:border-oxblood focus:outline-none lg:h-9 lg:w-[180px] ${selected.length ? 'border-ink' : 'border-edge'}`}>
        <Icon size={14} strokeWidth={1.5} className="shrink-0 text-ink-soft" aria-hidden="true" />
        <span className={`min-w-0 flex-1 truncate ${selected.length ? 'font-semibold' : ''}`}>{summary}</span>
        <ChevronDown size={14} strokeWidth={1.5} className={`shrink-0 text-ink-soft transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && place && createPortal(
        <div ref={panel} id={listId} role="group" aria-label={label} style={{ left: place.left, top: place.top, width: place.width }}
          className="fixed z-40 overflow-hidden rounded border border-hairline bg-paper text-ink shadow-float">
          {selected.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="block w-full border-b border-hairline px-3 py-2 text-left text-sm font-semibold text-oxblood hover:bg-vellum">
              {clearLabel}
            </button>
          )}
          <div className="max-h-[min(28rem,70vh)] overflow-y-auto py-1">
            {groups.length > 0 && (
              <div role="group" aria-label={groupsLabel} className="border-b border-hairline pb-1">
                {groupsLabel && <p aria-hidden="true" className={heading}>{groupsLabel}</p>}
                {groups.map(group => {
                  const count = group.members.filter(member => selected.includes(member)).length;
                  return (
                    <label key={group.label} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm font-semibold text-ink hover:bg-vellum">
                      <input type="checkbox" checked={count === group.members.length} onChange={() => toggleGroup(group.members)}
                        ref={input => { if (input) input.indeterminate = count > 0 && count < group.members.length; }}
                        className="h-4 w-4 shrink-0 cursor-pointer accent-[rgb(var(--rk-action))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-oxblood" />
                      <span className="min-w-0 flex-1 truncate">{group.label}</span>
                      <span className="shrink-0 text-xs font-normal tabular-nums text-ink-soft">{group.members.length}</span>
                    </label>
                  );
                })}
              </div>
            )}
            {groups.length > 0 && optionsLabel && <p aria-hidden="true" className={heading}>{optionsLabel}</p>}
            {options.length === 0 && <p className="px-3 py-2 text-sm text-ink-soft">{emptyLabel}</p>}
            {options.map(option => {
              const checked = selected.includes(option);
              return (
                <label key={option} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm text-ink hover:bg-vellum">
                  <input type="checkbox" checked={checked} onChange={() => toggle(option)}
                    className="h-4 w-4 shrink-0 cursor-pointer accent-[rgb(var(--rk-action))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-oxblood" />
                  <span className="min-w-0 truncate">{option}</span>
                </label>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};
