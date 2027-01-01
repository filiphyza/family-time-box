import { useMemo, useRef, useState } from 'react';
import type { ArchiveDocument, FamilyTreePerson, Photo } from '../types';
import { storageService } from '../services/storageService';
import type { FamilySuggestion, SuggestionDraft, SuggestionKind } from '../utils/familySuggestions';
import type { PeopleDirectory } from '../utils/personDirectory';
import { permissionsOf, type Member } from '../utils/roles';
import { trackWork } from '../utils/unsavedWork';

/** What the suggestions are about. A part that is not loaded is undefined: then nothing can be called deleted. */
export interface SuggestionTargets { photos?: Photo[]; documents?: ArchiveDocument[]; people?: FamilyTreePerson[]; directory: PeopleDirectory }

/** Corrections suggested by relatives, who see their own; editors see and decide them all. `apply` saves what one says. `currentId`: a photo that was joined with another one has its id now. */
export const useFamilySuggestions = (apply: (suggestion: FamilySuggestion, certain: boolean) => Promise<void>, currentId: (photoId: string) => string) => {
  const [loaded, setSuggestions] = useState<FamilySuggestion[]>([]);
  const suggestions = useMemo(() => loaded.map(item => item.kind === 'photo' && currentId(item.targetId) !== item.targetId ? { ...item, targetId: currentId(item.targetId) } : item), [loaded, currentId]);
  const [member, setMember] = useState<Member | null>(null); // null also when the archive has no relatives
  const save = useRef(apply);
  save.current = apply;
  const version = useRef(0);
  const store = () => storageService.familySuggestions()!;
  const put = (id: string, next: FamilySuggestion | null) => setSuggestions(current => [...current.filter(item => item.id !== id), ...(next ? [next] : [])]);

  const reset = () => { version.current++; setSuggestions([]); setMember(null); };
  const load = async (opener: Member) => {
    const current = ++version.current;
    if (!storageService.familySuggestions()) return;
    setMember(opener);
    try {
      const stored = await store().read(permissionsOf(opener.role).edit ? undefined : opener.email);
      if (current === version.current) setSuggestions(known => [...stored, ...known.filter(item => !stored.some(({ id }) => id === item.id))]);
    } catch (error) { console.error('Could not load the suggestions of relatives', error); } // the archive works without them
  };

  const send = (draft: SuggestionDraft): Promise<void> => trackWork(async () => {
    const suggestion: FamilySuggestion = { ...draft, by: member!.email, byPersonId: member!.personId, createdAt: Date.now(), status: 'waiting' };
    await store().send(suggestion);
    put(suggestion.id, suggestion);
  });
  const withdraw = (id: string): Promise<void> => trackWork(async () => { await store().withdraw(id); put(id, null); });

  /** Saves the value first: if noting the decision then fails, the suggestion still waits and can be confirmed again. `certain`: an unsure one is right. */
  const decide = (id: string, status: 'confirmed' | 'dismissed', certain = false): Promise<void> => trackWork(async () => {
    if (status === 'confirmed') {
      const stored = await store().get(id);
      if (stored?.status !== 'waiting') return put(id, stored); // someone else was first, or it was taken back
      await save.current(stored, certain);
    }
    put(id, await store().decide(id, status, member!.email));
  });

  /** For one item, or everything of one kind. */
  const waiting = (kind: SuggestionKind, targetId?: string) => suggestions.filter(item => item.status === 'waiting' && item.kind === kind && (!targetId || item.targetId === targetId))
    .sort((a, b) => a.createdAt - b.createdAt);
  return { suggestions, canSuggest: Boolean(member && !permissionsOf(member.role).edit), canDecide: Boolean(member && permissionsOf(member.role).edit), waiting, reset, load, send, withdraw, decide };
};
export type FamilySuggestionsApi = ReturnType<typeof useFamilySuggestions> & { targets: SuggestionTargets };
