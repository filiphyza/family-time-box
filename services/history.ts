// Reads the change history of the hosted archive. Loaded with the page that shows it.
import { collection, documentId, getDocsFromServer, getFirestore, limit, orderBy, query, startAfter, where } from 'firebase/firestore';
import { EDITOR_HISTORY, OWNER_HISTORY, type HistoryEntry, type HistoryKind } from '../utils/history';
import { firebaseAppFor } from './firebaseApp';
import { storageService } from './storageService';

export type StoredHistoryEntry = HistoryEntry & { id: string };
export interface HistoryFilter { target?: string; by?: string; kind?: HistoryKind }
const PAGE = 30;

/** Newest first. The kinds are always named: the rules refuse an editor who asks for all. */
export const loadHistory = async (owner: boolean, { target, by, kind }: HistoryFilter, after?: StoredHistoryEntry): Promise<{ entries: StoredHistoryEntry[]; more: boolean }> => {
  const { docs } = await getDocsFromServer(query(collection(getFirestore(firebaseAppFor(storageService.cloudConfig()!)), 'history'),
    where('kind', 'in', kind ? [kind] : owner ? OWNER_HISTORY : EDITOR_HISTORY),
    ...(target ? [where('targets', 'array-contains', target)] : []), ...(by ? [where('by', '==', by)] : []),
    // One save can make many entries at the same moment, so the id takes part in the order.
    orderBy('at', 'desc'), orderBy(documentId(), 'desc'), ...(after ? [startAfter(after.at, after.id)] : []), limit(PAGE + 1)));
  return { entries: docs.slice(0, PAGE).map(entry => ({ ...entry.data() as HistoryEntry, id: entry.id })), more: docs.length > PAGE };
};
