import { collection, doc, getDocsFromServer, query, runTransaction, where, type Firestore } from 'firebase/firestore';
import { parseFamilySuggestion, type FamilySuggestion } from '../utils/familySuggestions';
import { isPermissionDenied } from './firebaseApp';

export interface FamilySuggestionStore {
  read: (by?: string) => Promise<FamilySuggestion[]>;
  get: (id: string) => Promise<FamilySuggestion | null>;
  send: (suggestion: FamilySuggestion) => Promise<void>;
  withdraw: (id: string) => Promise<void>;
  decide: (id: string, status: 'confirmed' | 'dismissed', decidedBy: string) => Promise<FamilySuggestion | null>;
}
const at = (db: Firestore, id: string) => doc(db, 'suggestions', id);
// Transactions, unlike other writes, fail without a connection instead of waiting for one.
const once = { maxAttempts: 2 };

/** Everything that waits for a decision, or all that `by` suggested: a relative may not ask for more. */
export const readFamilySuggestions = async (db: Firestore, by?: string): Promise<FamilySuggestion[]> => {
  const all = collection(db, 'suggestions');
  return (await getDocsFromServer(by ? query(all, where('by', '==', by)) : query(all, where('status', '==', 'waiting')))).docs.flatMap(entry => parseFamilySuggestion(entry.data()) ?? []);
};

/** Sending the same one again is fine: the answer to the first try may have been lost. */
export const sendFamilySuggestion = async (db: Firestore, suggestion: FamilySuggestion): Promise<void> => {
  try { await runTransaction(db, async transaction => { transaction.set(at(db, suggestion.id), suggestion); }, once); }
  catch (error) {
    // A second write counts as a change, which is not allowed.
    if (isPermissionDenied(error) && (await readFamilySuggestions(db, suggestion.by)).some(item => item.id === suggestion.id)) return;
    throw error;
  }
};

/** Takes back one's own, as long as nobody decided. */
export const withdrawFamilySuggestion = (db: Firestore, id: string): Promise<void> =>
  runTransaction(db, async transaction => { transaction.delete(at(db, id)); }, once);

/** The suggestion as it is stored now; null when it was taken back. */
export const readFamilySuggestion = (db: Firestore, id: string): Promise<FamilySuggestion | null> =>
  runTransaction(db, async transaction => parseFamilySuggestion((await transaction.get(at(db, id))).data()), once);

/** Notes the decision, unless someone else was first. Returns what is stored. */
export const decideFamilySuggestion = (db: Firestore, id: string, status: 'confirmed' | 'dismissed', decidedBy: string): Promise<FamilySuggestion | null> =>
  runTransaction(db, async transaction => {
    const stored = parseFamilySuggestion((await transaction.get(at(db, id))).data());
    if (stored?.status !== 'waiting') return stored;
    const decision = { status, decidedBy, decidedAt: Date.now() };
    transaction.update(at(db, id), decision);
    return { ...stored, ...decision };
  }, once);
