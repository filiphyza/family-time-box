import React from 'react';
import type { Language } from '../types';
import { translations } from '../utils/translations';

/** Marks a date, place or person the family is not sure about. */
export const UnconfirmedBadge: React.FC<{ language: Language; compact?: boolean }> = ({ language, compact = false }) => {
  const t = translations[language];
  return <span role="note" aria-label={t.unconfirmed} title={t.unconfirmedHelp} className="inline-flex shrink-0 items-center border border-dashed border-oxblood bg-paper px-1.5 py-0.5 font-ui text-xs font-semibold uppercase not-italic leading-none tracking-[0.06em] text-oxblood">
    {compact ? '?' : t.unconfirmed}
  </span>;
};

export const UnconfirmedCheckbox: React.FC<{ language: Language; field: string; checked: boolean; onChange: (checked: boolean) => void }> = ({ language, field, checked, onChange }) => {
  const t = translations[language];
  return <label title={t.unconfirmedHelp} className={`inline-flex min-h-[28px] cursor-pointer items-center gap-2 text-xs ${checked ? 'font-semibold text-oxblood' : 'text-ink-soft'}`}>
    <input type="checkbox" aria-label={`${t.unconfirmed}: ${field}`} checked={checked} onChange={event => onChange(event.target.checked)} className="h-4 w-4 accent-[var(--oxblood)]" />
    {t.unconfirmed}
  </label>;
};
