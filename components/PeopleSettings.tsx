import React, { useEffect, useId, useState } from 'react';
import { Copy, UserPlus } from 'lucide-react';
import type { FamilyTreePerson, Language } from '../types';
import { memberId, type Member } from '../utils/roles';
import { peopleSettingsTranslations } from '../utils/peopleSettingsTranslations';
import { personLabel } from '../utils/people';
import { idKey, type PeopleDirectory } from '../utils/personDirectory';
import { translations } from '../utils/translations';
import { trackWork } from '../utils/unsavedWork';
import { addMember, AlreadyListedError, listMembers, removeMember, setMemberPerson, setMemberRole } from '../services/memberAdmin';
import { PersonPicker } from './PersonPicker';

type InvitedRole = 'relative' | 'editor';
export interface PeopleSettingsProps { people: FamilyTreePerson[]; directory: PeopleDirectory; language: Language }

/** Settings › People, for the owner: who may open the archive, as whom in the family tree, and what they may do. */
export const PeopleSettings: React.FC<PeopleSettingsProps> = ({ people, directory, language }) => {
  const t = translations[language], p = peopleSettingsTranslations[language];
  const [members, setMembers] = useState<Member[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const load = async () => {
    setLoadFailed(false);
    try { setMembers(await listMembers()); } catch (error) { console.error('Could not load who has access', error); setLoadFailed(true); }
  };
  useEffect(() => { void load(); }, []);
  const nameOf = (id: string) => { const person = people.find(item => item.id === id); return person && personLabel(person); };
  const put = (member: Member) => setMembers(current => [...(current ?? []).filter(item => item.email !== member.email), member]);
  const sorted = [...members ?? []].sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner') || a.addedAt - b.addedAt);
  const button = 'min-h-[40px] rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]';

  if (loadFailed) return <div role="alert" className="space-y-3 border-l-[3px] border-oxblood bg-vellum p-4 text-sm text-ink"><p>{p.loadFailed}</p><button type="button" onClick={() => void load()} className={button}>{t.treeRetry}</button></div>;
  if (!members) return <p role="status" className="py-6 text-sm text-ink-soft">{p.loading}</p>;
  return <div className="space-y-8 text-ink">
    <InviteForm {...{ people, directory, language, members, nameOf, button }} onInvited={put} />
    <section className="space-y-2">
      <h3 className="font-semibold">{p.list}</h3>
      <ul aria-label={p.list} className="divide-y divide-hairline border-y border-hairline">
        {sorted.map(member => <MemberRow key={member.email} {...{ member, directory, language, button }} name={nameOf(member.personId)} onChanged={put} onRemoved={() => setMembers(current => (current ?? []).filter(item => item.email !== member.email))} />)}
      </ul>
    </section>
  </div>;
};

interface RowProps { member: Member; name: string | undefined; directory: PeopleDirectory; language: Language; button: string; onChanged: (member: Member) => void; onRemoved: () => void }
const MemberRow: React.FC<RowProps> = ({ member, name, directory, language, button, onChanged, onRemoved }) => {
  const p = peopleSettingsTranslations[language];
  const { email, role, personId, lastSeenAt } = member;
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (change: () => Promise<void>, done: () => void) => {
    setBusy(true); setFailed(false);
    try { await trackWork(change); done(); } catch (error) { console.error('Could not change who has access', error); setFailed(true); } finally { setBusy(false); }
  };
  const seen = lastSeenAt ? `${p.lastSeen} ${new Date(lastSeenAt).toLocaleDateString(language === 'sk' ? 'sk-SK' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : p.invited;
  return <li className="space-y-2 py-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-52">
        <p className={`break-words font-semibold ${name ? '' : 'text-oxblood'}`}>{name ?? p.choose}</p>
        <p className="break-all text-ink-soft">{email}</p>
        <p className="text-xs text-ink-soft">{seen}</p>
      </div>
      {role === 'owner' ? <span className="font-semibold">{p.roles.owner}</span>
        : <select aria-label={`${p.role}: ${email}`} value={role} disabled={busy} onChange={event => { const next = event.target.value as InvitedRole; void save(() => setMemberRole(email, next), () => onChanged({ ...member, role: next })); }}
            className="min-h-[40px] rounded border border-edge bg-paper px-2 text-base sm:min-h-[36px] sm:text-sm">
            {(['relative', 'editor'] as const).map(item => <option key={item} value={item}>{p.roles[item]}</option>)}
          </select>}
    </div>
    {role !== 'owner' && <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} aria-expanded={choosing} aria-label={`${p.changePerson}: ${email}`} onClick={() => setChoosing(value => !value)} className={button}>{p.changePerson}</button>
      <button type="button" disabled={busy} aria-label={`${p.remove}: ${email}`} className={button}
        onClick={() => { if (window.confirm(p.removeConfirm.replace('{email}', email))) void save(() => removeMember(email), onRemoved); }}>{p.remove}</button>
    </div>}
    {choosing && <PersonPicker people={directory.people} excludedKeys={name ? [idKey(personId)] : []} treeOnly direction="inline" language={language} label={p.who} submitLabel={p.pick} autoFocus
      onSelect={choice => void save(() => setMemberPerson(email, choice.personId!), () => { onChanged({ ...member, personId: choice.personId! }); setChoosing(false); })} />}
    {failed && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-3 py-2">{p.failed}</p>}
  </li>;
};

interface InviteProps extends PeopleSettingsProps { members: Member[]; nameOf: (id: string) => string | undefined; button: string; onInvited: (member: Member) => void }
const InviteForm: React.FC<InviteProps> = ({ people, directory, language, members, nameOf, button, onInvited }) => {
  const t = translations[language], p = peopleSettingsTranslations[language];
  const title = useId();
  const [email, setEmail] = useState('');
  const [personId, setPersonId] = useState<string | null>(null);
  const [role, setRole] = useState<InvitedRole>('relative');
  const [state, setState] = useState<'saving' | 'wrong' | 'listed' | 'failed' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const already = members.filter(member => member.personId === personId).map(member => member.email);
  const ready = Boolean(email.trim() && personId && people.some(person => person.id === personId)) && state !== 'saving';
  const invite = async () => {
    const address = memberId(email);
    if (!ready || !personId) return;
    if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(address)) return setState('wrong');
    if (members.some(member => member.email === address)) return setState('listed');
    setState('saving'); setMessage(null); setCopied(false);
    try {
      onInvited(await trackWork(() => addMember(address, personId, role)));
      setMessage(p.message.replace('{site}', new URL(import.meta.env.BASE_URL, window.location.origin).href).replace('{email}', address));
      setEmail(''); setPersonId(null); setRole('relative'); setState(null);
    } catch (error) { console.error('Could not invite', error); setState(error instanceof AlreadyListedError ? 'listed' : 'failed'); }
  };
  const field = 'w-full rounded border border-edge bg-paper px-3 py-2 text-base focus:border-oxblood focus:outline-none sm:text-sm';
  const problem = state === 'wrong' ? p.wrong : state === 'listed' ? p.listed : state === 'failed' ? p.failed : null;
  return <section aria-labelledby={title} className="space-y-4">
    <h3 id={title} className="font-semibold">{p.invite}</h3>
    <input type="email" autoComplete="off" aria-label={t.emailAddress} placeholder={t.emailAddress} value={email} onChange={event => { setEmail(event.target.value); if (state !== 'saving') setState(null); }} className={field} />
    {personId ? <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><p className="font-semibold">{nameOf(personId)}</p><button type="button" onClick={() => setPersonId(null)} className={button}>{p.someoneElse}</button></div>
      : <div className="space-y-1.5"><p className="text-sm">{p.who}</p><PersonPicker people={directory.people} treeOnly direction="inline" language={language} label={p.who} submitLabel={p.pick} onSelect={choice => setPersonId(choice.personId!)} /></div>}
    {already.length > 0 && <p className="text-sm text-ink-soft">{p.already.replace('{email}', already.join(', '))}</p>}
    <fieldset className="space-y-1 text-sm"><legend className="mb-1">{p.role}</legend>
      {(['relative', 'editor'] as const).map(item => <label key={item} className="flex min-h-[40px] cursor-pointer items-start gap-2 py-1"><input type="radio" name={title} checked={role === item} onChange={() => setRole(item)} className="mt-0.5 h-4 w-4 accent-[rgb(var(--rk-action))]" />
        <span><span className="font-semibold">{p.roles[item]}</span><span className="block text-xs text-ink-soft">{p.roleHelp[item]}</span></span></label>)}
    </fieldset>
    {problem && <p role="alert" className="border-l-[3px] border-oxblood bg-vellum px-3 py-2 text-sm">{problem}</p>}
    <button type="button" disabled={!ready} onClick={() => void invite()} className="flex min-h-[44px] items-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px]"><UserPlus size={16} aria-hidden="true" />{p.inviteButton}</button>
    {message && <div className="space-y-2 border-l-[3px] border-ink-soft bg-vellum p-4">
      <p role="status" className="text-sm">{p.done}</p>
      <textarea readOnly rows={5} aria-label={p.messageLabel} value={message} onFocus={event => event.target.select()} className={field} />
      <button type="button" className={`${button} flex items-center gap-2`} onClick={() => void navigator.clipboard.writeText(message).then(() => setCopied(true), () => setCopied(false))}><Copy size={16} aria-hidden="true" />{copied ? p.copied : p.copy}</button>
    </div>}
  </section>;
};
