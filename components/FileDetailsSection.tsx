import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { ChevronDown, FileText } from 'lucide-react';
import type { Language, Photo } from '../types';
import { storageService } from '../services/storageService';
import { detailsOfShownScan, namesNotOnPhoto, shownScanId, type EditableDetail } from '../utils/fileDetails';
import { fileDetailsTranslations, formatTaken } from '../utils/fileDetailsTranslations';
import { MOST_LETTERS } from '../utils/fileSource';
import { dropText, keepText, keptTexts, onKeptTexts, type KeptText } from '../utils/keptTexts';
import { addText } from '../utils/movedDetails';
import { translations } from '../utils/translations';
import { isTyping, saveTyped, saveWhenLeft } from '../utils/typedText';

type OnChange = (field: EditableDetail, value: string) => void;
const BUTTON = 'min-h-[40px] shrink-0 rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink hover:border-ink-soft sm:min-h-[36px]';

const Row: React.FC<React.PropsWithChildren<{ label: React.ReactNode }>> = ({ label, children }) =>
  <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3"><dt className="break-words text-ink-soft">{label}</dt><dd className="min-w-0 whitespace-pre-line text-ink [overflow-wrap:anywhere]">{children}</dd></div>;

/** Saved when it is left. Escape brings back what was there. */
const DetailField: React.FC<{ field: EditableDetail; label: string; value: string; help?: string; onChange: OnChange; onFocusLost: () => void }> = ({ field, label, value, help, onChange, onFocusLost }) => {
  const id = useId(), [draft, setDraft] = useState<string>();
  const latest = useRef(value), before = useRef<string>(); // before: only when a long text was saved while it was still typed
  latest.current = value;
  const text = draft ?? value;
  useEffect(() => () => { if (isTyping(id)) saveTyped(); }, []); // another scan is shown now
  useLayoutEffect(() => () => { if (document.activeElement?.id === id) onFocusLost(); }, []); // while it is still on the page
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
    id, value: text, maxLength: MOST_LETTERS, 'aria-describedby': help && draft === undefined ? `${id}-help` : undefined, onFocus: () => { before.current = undefined; },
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

/** Adds a kept text to the present one, unless that has it: from an earlier press whose save failed, or entered by hand. */
const joinedText = (present: string, { value, using }: KeptText) =>
  using !== undefined && present.includes(value) ? present : addText(present, value);

interface Props {
  photo: Photo;
  language: Language;
  /** False when the photo does not have that scan any more; otherwise whether it was saved. */
  onChange: (scanId: string, field: EditableDetail, value: string) => false | Promise<boolean | void>;
  onAddPerson: (name: string) => void;
}
/** What the file of the shown scan says. The file's own texts stay as they are. */
export const FileDetailsSection: React.FC<Props> = ({ photo, language, onChange, onAddPerson }) => {
  const [open, setOpen] = useState(false), panelId = useId(), toggle = useRef<HTMLButtonElement>(null);
  const f = fileDetailsTranslations[language], details = detailsOfShownScan(photo), names = details ? namesNotOnPhoto(photo, details) : [];
  const scanId = shownScanId(photo), unavailable = storageService.fileDetailsUnavailable();
  const kept = useSyncExternalStore(onKeptTexts, () => keptTexts(photo.id)), items = useRef<HTMLUListElement>(null);
  const change: OnChange = (field, value) => { if (!onChange(scanId, field, value)) keepText(photo.id, { scanId, field, value }); };
  const leftBehind = useRef<string>(); // the scan whose field went away while somebody was typing in it
  useEffect(() => {
    if (!leftBehind.current || kept !== keptTexts(photo.id)) return; // its text is in the list with the next render
    const index = kept.map(item => item.scanId).lastIndexOf(leftBehind.current);
    leftBehind.current = undefined;
    ((items.current?.children[index] as HTMLElement | undefined) ?? toggle.current)?.focus();
  });
  const latest = useRef(details);
  latest.current = details;
  const use = async (item: KeptText) => {
    flushSync(saveTyped);
    const present = latest.current?.[item.field] ?? '';
    if (item.field !== 'back' && present && present !== item.value && present !== details?.[item.field]) return; // typed just now: both texts are shown first
    const next = item.field === 'back' && present.trim() ? joinedText(present, item) : item.value;
    item.using = next;
    if (await onChange(scanId, item.field, next)) drop(item);
  };
  const drop = (item: KeptText) => {
    const place = items.current?.children[keptTexts(photo.id).indexOf(item)];
    if (place?.contains(document.activeElement)) focusBeside(place);
    dropText(photo.id, item);
  };
  /** Before `place`, which has the focus, goes away. */
  const focusBeside = (place: Element | null) => ((place?.nextElementSibling ?? place?.previousElementSibling)?.querySelector('button') ?? toggle.current)?.focus();
  const { fileName = photo.fileName, printSize, printSizeCalculated, title, comment, subject, keywords, author, taken, camera, gps, byClaude, back } = details ?? {};
  // What is on the print is not hidden while a scan is shown that does not say it.
  const otherBacks = back?.trim() ? [] : new Set((photo.otherScans ?? []).flatMap(({ id }) => { const text = photo.fileDetails?.[id]?.back; return text?.trim() ? [text] : []; }));
  const field = (name: EditableDetail, help?: string) => <DetailField key={`${scanId} ${name}`} field={name} label={f.fields[name]} value={details?.[name] ?? ''} help={help} onChange={change} onFocusLost={() => { leftBehind.current = scanId; }} />;
  const text = (name: keyof typeof f.fields, value?: string, claude = false) => value ? <Row label={f.fields[name]}>{value}{claude && <span className="ml-2 whitespace-nowrap rounded border border-hairline px-1 text-xs text-ink-soft">{f.byClaude}</span>}</Row> : null;
  const add = (event: React.MouseEvent<HTMLButtonElement>, name: string) => {
    focusBeside(event.currentTarget.closest('li'));
    onAddPerson(name);
  };
  return <div className="space-y-3">
    {kept.length > 0 && <div role="alert"><ul ref={items} aria-label={f.kept} className="space-y-3">{kept.map((item, index) => {
      const present = details?.[item.field], replace = item.field !== 'back' && Boolean(present) && present !== item.value;
      return <li key={item.id} tabIndex={-1} aria-labelledby={`${panelId}-kept-${index}`}
        onKeyDown={event => { if (event.key !== 'Escape' || event.target !== event.currentTarget) return; event.preventDefault(); toggle.current?.focus(); }} // meant for the field that went away: the photo stays open
        className="space-y-2 rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm">
        <div id={`${panelId}-kept-${index}`} className="space-y-2">
          <p className="text-red-200">{f.notSaved}</p>
          <p className="whitespace-pre-line text-ink [overflow-wrap:anywhere]"><span className="text-ink-soft">{f.fields[item.field]}:</span> {item.value}</p>
          {replace && <p className="whitespace-pre-line text-ink [overflow-wrap:anywhere]"><span className="text-ink-soft">{f.there}:</span> {present}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {/* The key: a press that began on "Use here" must not end on "Replace". */}
          {!unavailable && <button key={String(replace)} type="button" onClick={() => void use(item)} className={BUTTON}>{replace ? f.replace : f.use}</button>}
          <button type="button" onClick={() => drop(item)} className={BUTTON}>{f.discard}</button>
        </div>
      </li>;
    })}</ul></div>}
    <button ref={toggle} type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)} className="flex min-h-[40px] w-full items-center gap-2 rounded border border-dashed border-edge px-3 text-left text-sm font-medium text-ink-soft hover:border-ink-soft hover:text-ink">
      <FileText size={16} aria-hidden="true" /><span className="flex-1">{translations[language].fileDetails}</span>
      <ChevronDown size={16} aria-hidden="true" className={`transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
    <div id={panelId} hidden={!open} className="space-y-4 rounded border border-hairline bg-slate-900/40 p-3 text-sm shadow-float">
      {unavailable ? <p className="text-ink">{f.unavailable}</p> : <>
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
          {[...otherBacks].map(text => <Row key={text} label={f.otherBack}>{text}</Row>)}
        </dl>
        {names.length > 0 && <div className="space-y-2 border-t border-hairline pt-3">
          <p id={`${panelId}-names`} className="text-ink-soft">{f.notOnPhoto}</p>
          <ul aria-labelledby={`${panelId}-names`} className="space-y-2">{names.map(name => <li key={name} className="flex items-center justify-between gap-3 text-ink">
            <span className="min-w-0 break-words">{name}</span>
            <button type="button" aria-label={`${f.add}: ${name}`} onClick={event => add(event, name)} className={BUTTON}>{f.add}</button>
          </li>)}</ul>
        </div>}
      </>}
    </div>
  </div>;
};
