import React from 'react';
import { CalendarDays, Images, X } from 'lucide-react';
import type { Language } from '../types';
import { translations } from '../utils/translations';

interface Props {
  count: number;
  hidden: number; // selected photos the filters leave out at the moment
  shown: number; // photos the filters show
  allShownSelected: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onEdit: () => void;
  onSeries?: () => void; // given while photo series are shown
  onDone: () => void;
  language: Language;
}

/** What to do with the selected photos; stays at the bottom of the screen while photos are being selected. */
export const SelectionBar: React.FC<Props> = ({ count, hidden, shown, allShownSelected, onSelectAll, onClear, onEdit, onSeries, onDone, language }) => {
  const t = translations[language];
  const quiet = 'min-h-[44px] rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink hover:border-ink-soft sm:min-h-[36px]';
  return <div className="pointer-events-none fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-30 flex justify-center sm:bottom-6 sm:px-4">
    <div role="region" aria-label={t.selectPhotos} className="pointer-events-auto flex w-full flex-wrap items-center gap-x-3 gap-y-2 border-t border-hairline bg-paper px-4 py-2.5 text-ink shadow-float sm:w-auto sm:rounded sm:border">
      <p role="status" className="min-w-0 flex-1 text-sm sm:flex-none">
        {count ? <><span className="font-semibold">{t.bulkSelected}: <span className="tabular-nums">{count}</span></span>{hidden > 0 && <span className="text-ink-soft"> ({t.selectedHidden}: {hidden})</span>}</> : t.selectHelp}
      </p>
      <button type="button" onClick={allShownSelected || !shown ? onClear : onSelectAll} disabled={!shown && !count} className={quiet}>
        {allShownSelected || !shown ? t.clearSelection : `${t.selectAll} (${shown})`}
      </button>
      <button type="button" onClick={onDone} aria-label={t.selectEnd} title={t.selectEnd} className="flex h-11 w-9 items-center justify-center rounded text-ink-soft hover:text-ink sm:order-last sm:h-9"><X size={18} strokeWidth={1.5} aria-hidden="true" /></button>
      {onSeries && <button type="button" onClick={onSeries} disabled={!count} className={`${quiet} flex w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto`}>
        <Images size={16} strokeWidth={1.5} aria-hidden="true" />{t.seriesAdd}
      </button>}
      <button type="button" onClick={onEdit} disabled={!count} className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px] sm:w-auto">
        <CalendarDays size={16} strokeWidth={1.5} aria-hidden="true" />{t.bulkTitle}
      </button>
    </div>
  </div>;
};
