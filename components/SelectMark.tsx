import React from 'react';
import { Check } from 'lucide-react';
import type { Language } from '../types';
import { translations } from '../utils/translations';

interface Props {
  /** Given while photos are being selected; the whole print is then the switch. */
  selected?: boolean | 'mixed';
  /** Starts selecting with this print. Given where the mark is shown all the time. */
  onStart?: (event: React.MouseEvent) => void;
  language: Language;
}

/** The round mark in the corner of a print. For the mouse only: the keyboard has the Select button. */
export const SelectMark: React.FC<Props> = ({ selected, onStart, language }) => {
  if (selected === undefined && !onStart) return null;
  return <span aria-hidden="true" className="rk-check" title={selected === undefined ? translations[language].select : undefined}
    onClick={selected === undefined ? event => { event.preventDefault(); event.stopPropagation(); onStart!(event); } : undefined}>
    {selected === true ? <Check size={9} strokeWidth={4} /> : selected === 'mixed' && <span className="h-[1.5px] w-1.5 bg-ink" />}
  </span>;
};
