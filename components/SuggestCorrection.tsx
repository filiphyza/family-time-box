import React, { useId, useState } from 'react';
import type { Language } from '../types';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import { useUnsavedInput } from '../hooks/useUnsavedInput';
import { FIELDS_OF, isDateField, MAY_BE_UNSURE, type FamilySuggestion, type SuggestionField, type SuggestionKind } from '../utils/familySuggestions';
import { familySuggestionTranslations } from '../utils/familySuggestionTranslations';
import { markUnconfirmed } from '../utils/partialDates';
import type { PersonChoice } from '../utils/personDirectory';
import { translations } from '../utils/translations';
import { describeTarget, proposedText } from './FamilySuggestionList';
import { ModalDialog } from './ModalDialog';
import { PersonPicker } from './PersonPicker';
import { PhotoDateField } from './PhotoDateField';

interface Props { family: FamilySuggestionsApi; kind: SuggestionKind; targetId: string; language: Language; onClose: () => void }

/** A relative says what is wrong and what is right; below are the suggestions they sent before. */
export const SuggestCorrection: React.FC<Props> = ({ family, kind, targetId, language, onClose }) => {
  const f = familySuggestionTranslations[language];
  const { directory } = family.targets;
  const [id, setId] = useState(() => crypto.randomUUID()); // the same one is sent again after a failure
  const [field, setField] = useState<SuggestionField | null>(null);
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [person, setPerson] = useState<PersonChoice | null>(null);
  const [unsure, setUnsure] = useState(false);
  const [reason, setReason] = useState('');
  const [state, setState] = useState<'editing' | 'sending' | 'sent' | 'failed'>('editing');
  const [notTakenBack, setNotTakenBack] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const names = useId();
  const proposed = field === 'person' ? person?.name ?? '' : value.trim();
  const sending = state === 'sending';
  useUnsavedInput(Boolean(proposed || reason.trim()));
  const { title } = describeTarget(kind, targetId, family.targets, language);
  const mine = family.suggestions.filter(item => item.kind === kind && item.targetId === targetId).sort((a, b) => b.createdAt - a.createdAt);

  const choose = (next: SuggestionField) => { setField(next); setValue(''); setInvalid(false); setPerson(null); setUnsure(false); setState('editing'); };
  const edit = (next: string) => { setValue(next); setState('editing'); };
  const send = async () => {
    if (!field || !proposed || invalid || sending) return;
    setState('sending');
    try {
      await family.send({ id, kind, targetId, field, value: proposed, ...(person?.personId ? { personId: person.personId } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}), ...(unsure && MAY_BE_UNSURE.includes(field) ? { unsure: true as const } : {}) });
      setId(crypto.randomUUID()); setField(null); setValue(''); setPerson(null); setReason(''); setUnsure(false); setState('sent');
    } catch (error) { console.error('Could not send a suggestion', error); setState('failed'); }
  };
  const takeBack = async (item: FamilySuggestion) => {
    setRemoving(item.id); setNotTakenBack(null);
    try { await family.withdraw(item.id); } catch (error) { console.error('Could not take a suggestion back', error); setNotTakenBack(item.id); } finally { setRemoving(null); }
  };

  const input = 'w-full rounded border border-edge bg-paper px-3 py-2 text-base text-ink focus:border-oxblood focus:outline-none sm:text-sm';
  const label = 'block space-y-1.5 text-sm font-semibold';
  return <ModalDialog title={translations[language].suggestCorrection} note={title} language={language} busy={sending} onClose={onClose}>
    <fieldset disabled={sending} className="min-w-0 space-y-4">
      <fieldset className="min-w-0"><legend className="mb-1 text-sm font-semibold">{f.what}</legend>
        <div className="flex flex-wrap gap-x-5">
          {FIELDS_OF[kind].map(item => <label key={item} className="flex min-h-[40px] cursor-pointer items-center gap-2 text-sm">
            <input type="radio" name={names} checked={field === item} onChange={() => choose(item)} className="h-4 w-4 accent-[rgb(var(--rk-action))]" />{f.fields[item]}</label>)}
        </div>
      </fieldset>
      {field && (isDateField(field) ? <PhotoDateField key={field} value={value} language={language} label={f.right} required onChange={edit} onInvalidChange={setInvalid} />
        : field === 'person' ? (person
          ? <p className="flex flex-wrap items-center justify-between gap-2 text-sm">{directory.label({ key: '', ...person })}
              <button type="button" onClick={() => setPerson(null)} className="min-h-[40px] px-2 font-semibold underline-offset-4 hover:underline">{f.changePerson}</button></p>
          : <PersonPicker people={directory.people} language={language} label={f.right} submitLabel={translations[language].addPerson} direction="inline" onSelect={choice => { setPerson(choice); setState('editing'); }} />)
        : <label className={label}><span>{field === 'other' ? f.message : f.right}</span>
            {field === 'description' || field === 'other' ? <textarea rows={4} maxLength={2000} value={value} onChange={event => edit(event.target.value)} className={`${input} font-normal`} />
              : <input type="text" maxLength={2000} value={value} onChange={event => edit(event.target.value)} className={`${input} font-normal`} />}</label>)}
      {field && MAY_BE_UNSURE.includes(field) && <label className="flex min-h-[40px] cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={unsure} onChange={event => { setUnsure(event.target.checked); setState('editing'); }} className="h-4 w-4 accent-[rgb(var(--rk-action))]" />{f.unsure}</label>}
      {field && <label className={label}><span>{f.reason}</span>
        <textarea rows={2} maxLength={500} value={reason} onChange={event => { setReason(event.target.value); setState('editing'); }} className={`${input} font-normal`} /></label>}
      {field && <button type="button" onClick={() => void send()} disabled={!proposed || invalid} className="min-h-[44px] rounded bg-action px-5 text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px]">{sending ? f.sending : f.send}</button>}
    </fieldset>
    {state === 'sent' && <p role="status" className="border-l-[3px] border-ink-soft bg-vellum px-4 py-3 text-sm">{f.sent}</p>}
    {state === 'failed' && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-4 py-3 text-sm">{f.notSent}</p>}
    {mine.length > 0 && <section className="space-y-1"><h3 className="text-sm font-semibold">{f.mine}</h3>
      <ul aria-label={f.mine} className="divide-y divide-hairline text-sm">
        {mine.map(item => { const text = markUnconfirmed(proposedText(item, family.targets, language), item.unsure); return <li key={item.id} className="flex items-center justify-between gap-3 py-2">
          <div className="min-w-0"><p className="line-clamp-3 break-words">{f.fields[item.field]}: {text}</p><p className="text-xs text-ink-soft">{f[item.status]}</p>
            {notTakenBack === item.id && <p role="alert" className="text-xs text-oxblood">{f.notTakenBack}</p>}</div>
          {item.status === 'waiting' && <button type="button" disabled={removing !== null} aria-label={`${f.takeBack}: ${text}`} onClick={() => void takeBack(item)} className="min-h-[40px] shrink-0 px-2 font-semibold underline-offset-4 hover:underline disabled:opacity-45">{f.takeBack}</button>}
        </li>; })}
      </ul></section>}
  </ModalDialog>;
};
