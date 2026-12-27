import React, { useEffect, useId, useRef } from 'react';
import { Check, ChevronDown, Palette, RotateCcw, RotateCw } from 'lucide-react';
import type { Language } from '../types';
import { translations } from '../utils/translations';
import { MAX_RESTORATION_NOTES, type QuarterTurns, type RestorationPreset } from '../services/aiProvider';
import { RESTORATION_PRESETS } from '../services/restorationOptions';

interface RestoreInstructionsProps {
  language: Language;
  open: boolean;
  onToggle: () => void;
  notes: string;
  onNotesChange: (notes: string) => void;
  presets: readonly RestorationPreset[];
  onPresetsChange: (presets: RestorationPreset[]) => void;
  rotation: QuarterTurns;
  onRotationChange: (rotation: QuarterTurns) => void;
  disabled?: boolean;
}

// Optional guidance for one restoration run. The notes are plain text: React renders them as text,
// the prompt builder strips anything markup-like and fences them, and rotation never reaches the
// model as words (the scan is turned on a canvas first).
export const RestoreInstructions: React.FC<RestoreInstructionsProps> = ({
  language, open, onToggle, notes, onNotesChange, presets, onPresetsChange, rotation, onRotationChange, disabled,
}) => {
  const t = translations[language];
  const panelId = useId();
  const notesId = useId();
  const helpId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const colorRef = useRef<HTMLInputElement>(null);
  const insertRef = useRef<(text: string) => void>(() => {});
  const hasInput = notes.trim().length > 0 || rotation !== 0;

  const insert = (text: string) => {
    const area = textareaRef.current;
    const start = area?.selectionStart ?? notes.length;
    const end = area?.selectionEnd ?? notes.length;
    const before = notes.slice(0, start);
    const piece = `${!before.trim() || /\s$/.test(before) ? '' : ' '}${text}`;
    const next = (before + piece + notes.slice(end)).slice(0, MAX_RESTORATION_NOTES);
    onNotesChange(next);
    requestAnimationFrame(() => {
      const caret = Math.min(next.length, before.length + piece.length);
      area?.focus();
      area?.setSelectionRange(caret, caret);
    });
  };

  insertRef.current = insert;

  // React's onChange on a color input fires on every drag step; the native change event fires
  // once, when the picker closes.
  useEffect(() => {
    const input = colorRef.current;
    if (!input) return;
    const onPicked = () => insertRef.current(input.value);
    input.addEventListener('change', onPicked);
    return () => input.removeEventListener('change', onPicked);
  }, [open]);

  const presetNames: Record<RestorationPreset, string> = { defects: t.restoreChipDefects, sharpen: t.restoreChipSharpen, keepBw: t.restoreChipKeepBw,
    borders: t.restoreChipBorders, contrast: t.restoreChipContrast, skin: t.restoreChipSkin };
  const rotations: { value: QuarterTurns; label: string; icon?: React.ReactNode }[] = [
    { value: 0, label: t.restoreRotateNone },
    { value: 3, label: t.restoreRotateLeft, icon: <RotateCcw size={14} aria-hidden="true" /> },
    { value: 1, label: t.restoreRotateRight, icon: <RotateCw size={14} aria-hidden="true" /> },
    { value: 2, label: t.restoreRotate180 },
  ];

  return (
    <section className="rounded border border-hairline bg-slate-900/40">
      <button
        type="button" onClick={onToggle} aria-expanded={open} aria-controls={panelId}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-semibold text-white"
      >
        <span>{t.restoreInstructions}{!open && hasInput && <span className="ml-2 inline-block h-2 w-2 rounded-full bg-sepia-400 align-middle" aria-hidden="true" />}</span>
        {!open && <span className="ml-auto text-xs font-normal tabular-nums text-slate-400" aria-hidden="true">{presets.length} / {RESTORATION_PRESETS.length}</span>}
        <ChevronDown size={16} aria-hidden="true" className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div id={panelId} className="space-y-3 border-t border-hairline p-3">
          <fieldset className="space-y-1">
            <legend className="text-xs font-medium text-slate-200">{t.restorePresets}</legend>
            <div className="flex flex-wrap gap-1.5">
              {RESTORATION_PRESETS.map(preset => {
                const on = presets.includes(preset);
                return <button key={preset} type="button" aria-pressed={on} disabled={disabled} title={preset === 'keepBw' ? t.restoreKeepBwHelp : undefined}
                  onClick={() => onPresetsChange(on ? presets.filter(item => item !== preset) : [...presets, preset])}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs disabled:opacity-50 ${on ? 'border-sepia-500 bg-sepia-900/40 text-sepia-100' : 'border-slate-600 text-slate-200 hover:bg-slate-700'}`}>
                  {on && <Check size={12} aria-hidden="true" />}{presetNames[preset]}
                </button>;
              })}
            </div>
          </fieldset>
          <div className="space-y-1">
            <label htmlFor={notesId} className="text-xs font-medium text-slate-200">{t.restoreInstructionsLabel}</label>
            <textarea
              id={notesId} ref={textareaRef} value={notes} rows={3} maxLength={MAX_RESTORATION_NOTES}
              disabled={disabled} spellCheck aria-describedby={helpId}
              placeholder={t.restoreInstructionsPlaceholder}
              onChange={event => onNotesChange(event.target.value.slice(0, MAX_RESTORATION_NOTES))}
              className="w-full resize-y rounded-lg border border-slate-600 bg-slate-800 p-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sepia-500 focus:outline-none disabled:opacity-60"
            />
            <div className="flex items-start justify-between gap-3 text-xs text-slate-400">
              <p id={helpId}>{t.restoreInstructionsHelp}</p>
              <span className="shrink-0 tabular-nums" aria-live="polite">{MAX_RESTORATION_NOTES - notes.length} {t.restoreInstructionsCount}</span>
            </div>
            <div>
              <label className={`inline-flex cursor-pointer items-center gap-1 rounded-full border border-slate-600 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 ${disabled ? 'pointer-events-none opacity-50' : ''}`} title={t.restoreColorHelp}>
                <Palette size={12} aria-hidden="true" />
                {t.restoreColor}
                <input type="color" ref={colorRef} className="sr-only" disabled={disabled} defaultValue="#2b3a67" aria-label={t.restoreColor} />
              </label>
            </div>
          </div>

          <fieldset className="space-y-1">
            <legend className="text-xs font-medium text-slate-200">{t.restoreRotation}</legend>
            <div className="flex flex-wrap gap-1.5">
              {rotations.map(option => (
                <label key={option.value} className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-xs ${rotation === option.value ? 'border-sepia-500 bg-sepia-900/40 text-sepia-100' : 'border-slate-600 text-slate-200 hover:bg-slate-700'}`}>
                  <input type="radio" className="sr-only" name={`${panelId}-rotation`} value={option.value}
                    checked={rotation === option.value} disabled={disabled} onChange={() => onRotationChange(option.value)} />
                  {option.icon}{option.label}
                </label>
              ))}
            </div>
          </fieldset>

          {hasInput && (
            <button type="button" disabled={disabled} onClick={() => { onNotesChange(''); onRotationChange(0); }}
              className="text-xs text-sepia-200 underline disabled:opacity-50">{t.restoreClear}</button>
          )}
        </div>
      )}
    </section>
  );
};
