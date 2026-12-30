import React, { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, CircleDashed } from 'lucide-react';
import type { Language, MissingDetail } from '../types';
import { usePopover } from '../hooks/usePopover';
import { MISSING_DETAILS } from '../utils/archiveFilters';
import { translations } from '../utils/translations';

interface MissingFilterProps { selected: readonly MissingDetail[]; onChange: (selected: MissingDetail[]) => void; language: Language }

/** The photos without a date, a place or a person: a checklist under a button, which is only an icon in the narrow desktop toolbar. */
export const MissingFilter: React.FC<MissingFilterProps> = ({ selected, onChange, language }) => {
  const t = translations[language];
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { trigger, panel, place } = usePopover(open, () => setOpen(false), width => window.innerWidth >= 1024 ? 220 : width);
  const names: Record<MissingDetail, string> = { date: t.missingDate, place: t.missingPlace, person: t.missingPerson };
  const chosen = selected.map(detail => names[detail]);
  const active = chosen.length > 0;
  return (
    <div className="relative w-full shrink-0 lg:w-auto">
      <button ref={trigger} type="button" aria-label={t.missingDetails} title={active ? `${t.missingDetails}: ${chosen.join(', ')}` : t.missingDetails}
        aria-expanded={open} aria-controls={listId} onClick={() => setOpen(value => !value)}
        className={`flex h-10 w-full items-center gap-2 rounded border pl-3 pr-2.5 text-left text-sm lg:h-9 lg:px-2 ${active ? 'border-ink bg-paper font-semibold text-ink lg:border-oxblood lg:bg-oxblood lg:text-on-oxblood' : 'border-edge bg-paper text-ink hover:border-ink-soft'}`}>
        <CircleDashed size={16} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate lg:hidden">{!active ? t.missingDetails : chosen.length === 1 ? chosen[0] : `${chosen[0]} +${chosen.length - 1}`}</span>
        <ChevronDown size={14} strokeWidth={1.5} className={`shrink-0 text-ink-soft transition-transform lg:hidden ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && place && createPortal(
        <div ref={panel} id={listId} role="group" aria-label={t.missingDetails} style={{ left: place.left, top: place.top, width: place.width }}
          className="fixed z-40 rounded border border-hairline bg-paper py-1 text-ink shadow-float">
          {MISSING_DETAILS.map((detail, position) => (
            <label key={detail} className="flex min-h-[40px] cursor-pointer items-center gap-2.5 px-3 text-sm hover:bg-vellum lg:min-h-[34px]">
              <input type="checkbox" autoFocus={position === 0} checked={selected.includes(detail)}
                onChange={event => onChange(MISSING_DETAILS.filter(item => item === detail ? event.target.checked : selected.includes(item)))}
                className="h-4 w-4 shrink-0 cursor-pointer accent-[rgb(var(--rk-action))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-oxblood" />
              {names[detail]}
            </label>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
};
