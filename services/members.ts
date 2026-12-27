import { collection, doc, getDoc, getDocsFromServer, updateDoc, type Firestore } from 'firebase/firestore';
import { memberId, parseMember, type Member } from '../utils/roles';
import { isPermissionDenied, signedInEmail } from './firebaseApp';

const VISIT_MS = 24 * 60 * 60 * 1000;

/** Says in a record who saves it; the rules refuse a save without it, and the change history shows it. */
export const signature = (): { changedBy?: string; changedVia?: 'app' } => {
  const email = signedInEmail();
  return email ? { changedBy: memberId(email), changedVia: 'app' } : {};
};
/** What a record says just before it is deleted, as a deletion itself cannot say who it was. */
export const deletion = () => {
  const { changedBy, changedVia } = signature();
  return changedBy ? { deletingBy: changedBy, changedBy, changedVia } : null;
};
/** Marks the record, then deletes it. One that is gone already is fine. */
export const deleteSigned = async (mark: (fields: Record<string, unknown>) => Promise<void>, remove: () => Promise<void>): Promise<void> => {
  const fields = deletion();
  if (fields) try { await mark(fields); } catch (error) { if ((error as { code?: string }).code !== 'not-found') throw error; }
  await remove();
};

/** The record as the app knows it. */
export const unsigned = <T>(record: T): T => {
  if (!record || typeof record !== 'object') return record;
  const { changedBy: _by, changedVia: _via, deletingBy: _deleting, ...rest } = record as Record<string, unknown>;
  return rest as T;
};

/** Whoever has the archive on their own computer may do everything there. */
export const LOCAL_OWNER: Member = { email: '', personId: '', role: 'owner', addedAt: 0 };

/** The record of whoever is signed in, null when there is none. Without a connection it is the one this device knows. */
export const readOwnMember = async (db: Firestore): Promise<Member | null> => {
  const id = memberId(signedInEmail() || '');
  if (!id) return null;
  const record = doc(db, 'members', id), snapshot = await getDoc(record), { fromCache } = snapshot.metadata;
  if (!snapshot.exists() && fromCache) throw new Error('Nobody could be asked who may open the archive.');
  const member = parseMember(id, snapshot.data());
  // Only for the owner's list of people.
  if (member && !fromCache && Date.now() - (member.lastSeenAt || 0) > VISIT_MS) void updateDoc(record, { lastSeenAt: Date.now() }).catch(() => {});
  return member;
};

/** Everyone who may open the archive, as the server has it now. Only the owner may ask. */
export const readMembers = async (db: Firestore): Promise<Member[]> =>
  (await getDocsFromServer(collection(db, 'members'))).docs.flatMap(entry => parseMember(entry.id, entry.data()) ?? []);

/** Whether the rules refused a save, also inside the errors that stand for it. */
export const isRefused = (error: unknown): boolean => isPermissionDenied(error) || isPermissionDenied((error as { cause?: unknown } | null)?.cause);
let refused = () => {};
/** Calls back whenever the rules refuse a save: the role was changed while the page was open. */
export const onRefusedSave = (callback: () => void): void => { refused = callback; };
/** Reports refused saves made with these methods, which work as before. */
export const reportRefused = <T extends object>(target: T, methods: (keyof T)[]): T => {
  for (const name of methods) {
    const method = (target[name] as (...args: unknown[]) => Promise<unknown>).bind(target);
    (target as Record<keyof T, unknown>)[name] = (...args: unknown[]) => method(...args).catch(error => { if (isRefused(error)) refused(); throw error; });
  }
  return target;
};
