import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, FileText } from 'lucide-react';
import type { Language, Photo } from '../types';
import { storageService } from '../services/storageService';
import { detailsOfShownScan, namesNotOnPhoto, shownScanId, type EditableDetail } from '../utils/fileDetails';
import { hasScan } from '../utils/fileSource';
import { fileDetailsTranslations, formatTaken } from '../utils/fileDetailsTranslations';
import { useUnsavedInput } from '../hooks/useUnsavedInput';
import { translations } from '../utils/translations';
import { isTyping, saveTyped, saveWhenLeft } from '../utils/typedText';

type OnChange = (field: EditableDetail, value: string) => void;
type Typed = Partial<Record<EditableDetail, string>>;

const Row: React.FC<React.PropsWithChildren<{ label: React.ReactNode }>> = ({ label, children }) =>
  <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3"><dt className="break-words text-ink-soft">{label}</dt><dd className="min-w-0 whitespace-pre-line text-ink [overflow-wrap:anywhere]">{children}</dd></div>;

/** Saved when it is left. Escape brings back what was there. */
const DetailField: React.FC<{ field: EditableDetail; label: string; value: string; help?: string; onChange: OnChange }> = ({ field, label, value, help, onChange }) => {
  const id = useId(), [draft, setDraft] = useState<string>();
  const latest = useRef(value), before = useRef<string>(); // before: only when a long text was saved while it was still typed
  latest.current = value;
  const text = draft ?? value;
  useEffect(() => () => { if (isTyping(id)) saveTyped(); }, []); // another scan is shown now
  const write = (next: string) => {
    setDraft(next);
    saveWhenLeft(id, () => {
      setDraft(undefined);
      if (next === latest.current) return;
      before.current ??= latest.current;
      onChange(field, next);
    });
  };
  const box = {
    id, value: text, 'aria-describedby': help && draft === undefined ? `${id}-help` : undefined, onFocus: () => { before.current = undefined; },
    onKeyDown: (event: React.KeyboardEvent) => {
      const old = before.current ?? value;
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || text === old) return;
      event.preventDefault(); // the photo stays open
      write(old);
    },
    className: 'block w-full rounded border border-edge bg-paper px-2 py-1.5 text-base text-ink sm:text-sm',
  };
  return <Row label={<label htmlFor={id} className="block pt-1.5">{label}</label>}>
    {field === 'back' || field === 'path' ? <textarea {...box} rows={2} onChange={event => write(field === 'path' ? event.target.value.replace(/\n/g, '') : event.target.value)} className={`${box.className} resize-y [field-sizing:content]`} />
      : <input {...box} type="text" autoComplete="off" onChange={event => write(event.target.value)} />}
    {help && draft === undefined && <p id={`${id}-help`} className="pt-1 text-xs text-ink-soft">{help}</p>}
  </Row>;
};

interface Props {
  photo: Photo;
  language: Language;
  /** False when the photo does not have that scan any more. */
  onChange: (scanId: string, field: EditableDetail, value: string) => boolean;
  onAddPerson: (name: string) => void;
}
/** What the file of the shown scan says. The file's own texts stay as they are. */
export const FileDetailsSection: React.FC<Props> = ({ photo, language, onChange, onAddPerson }) => {
  const [open, setOpen] = useState(false), panelId = useId(), toggle = useRef<HTMLButtonElement>(null);
  const f = fileDetailsTranslations[language], details = detailsOfShownScan(photo), names = details ? namesNotOnPhoto(photo, details) : [];
  const [unsaved, setUnsaved] = useState<Typed>({}), scanId = shownScanId(photo), lost = Object.entries(unsaved) as [EditableDetail, string][];
  const typed = useRef<{ scanId: string; texts: Typed }>({ scanId, texts: {} });
  useUnsavedInput(lost.length > 0);
  const change: OnChange = (field, value) => {
    if (!onChange(scanId, field, value)) setUnsaved(kept => ({ ...kept, [field]: value }));
    else {
      if (typed.current.scanId === scanId) typed.current.texts[field] = value;
      setUnsaved(({ [field]: _saved, ...kept }) => kept);
    }
  };
  // Another device turned the scan before this one noticed: what was typed about it was refused, unless it went along to the new name.
  useEffect(() => {
    const { scanId: before, texts } = typed.current;
    typed.current = { scanId, texts: {} };
    if (before === scanId || hasScan(photo, before)) return;
    const missing = (Object.entries(texts) as [EditableDetail, string][]).filter(([field, text]) => text.trim() && text !== details?.[field]);
    if (missing.length) setUnsaved(kept => ({ ...kept, ...Object.fromEntries(missing) }));
  }, [scanId]);
  const { fileName = photo.fileName, printSize, printSizeCalculated, title, comment, subject, keywords, author, taken, camera, gps, byClaude } = details ?? {};
  const field = (name: EditableDetail, help?: string) => <DetailField key={`${scanId} ${name}`} field={name} label={f.fields[name]} value={details?.[name] ?? ''} help={help} onChange={change} />;
  const text = (name: keyof typeof f.fields, value?: string, claude = false) => value ? <Row label={f.fields[name]}>{value}{claude && <span className="ml-2 whitespace-nowrap rounded border border-hairline px-1 text-xs text-ink-soft">{f.byClaude}</span>}</Row> : null;
  const add = (event: React.MouseEvent<HTMLButtonElement>, name: string) => {
    const item = event.currentTarget.closest('li');
    ((item?.nextElementSibling ?? item?.previousElementSibling)?.querySelector('button') ?? toggle.current)?.focus(); // this button goes away
    onAddPerson(name);
  };
  return <div className="space-y-3">
    {lost.length > 0 && <div role="alert" className="space-y-2 rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm text-red-200"><p>{translations[language].photoSaveFailed}</p>{lost.map(([field, value]) => <p key={field} className="whitespace-pre-line text-ink [overflow-wrap:anywhere]">{f.fields[field]}: {value}</p>)}</div>}
    <button ref={toggle} type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)} className="flex min-h-[40px] w-full items-center gap-2 rounded border border-dashed border-edge px-3 text-left text-sm font-medium text-ink-soft hover:border-ink-soft hover:text-ink">
      <FileText size={16} aria-hidden="true" /><span className="flex-1">{translations[language].fileDetails}</span>
      <ChevronDown size={16} aria-hidden="true" className={`transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
    <div id={panelId} hidden={!open} className="space-y-4 rounded border border-hairline bg-slate-900/40 p-3 text-sm shadow-float">
      {storageService.fileDetailsUnavailable() ? <p className="text-ink">{f.unavailable}</p> : <>
        <dl className="space-y-3">
          {text('fileName', fileName)}
          {field('path')}
          {field('originalScan')}
          {field('printSize', printSizeCalculated && printSize && f.about.replace('{size}', printSize))}
          {text('title', title, byClaude)}
          {text('comment', comment?.trim() === title?.trim() ? undefined : comment, byClaude)}
          {text('subject', subject)}
          {text('keywords', keywords?.join('; '))}
          {text('author', author)}
          {text('taken', taken && formatTaken(taken, language))}
          {text('camera', camera && [camera.make, camera.model].filter(Boolean).join(' '))}
          {text('gps', gps && `${gps.latitude.toFixed(5)}, ${gps.longitude.toFixed(5)}`)}
          {field('back')}
        </dl>
        {names.length > 0 && <div className="space-y-2 border-t border-hairline pt-3">
          <p id={`${panelId}-names`} className="text-ink-soft">{f.notOnPhoto}</p>
          <ul aria-labelledby={`${panelId}-names`} className="space-y-2">{names.map(name => <li key={name} className="flex items-center justify-between gap-3 text-ink">
            <span className="min-w-0 break-words">{name}</span>
            <button type="button" aria-label={`${f.add}: ${name}`} onClick={event => add(event, name)} className="min-h-[40px] shrink-0 rounded border border-edge bg-paper px-3 text-sm font-semibold hover:border-ink-soft sm:min-h-[36px]">{f.add}</button>
          </li>)}</ul>
        </div>}
      </>}
    </div>
  </div>;
};
