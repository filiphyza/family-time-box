// What only the owner does with the list of people. Loaded with Settings › People.
import { doc, getFirestore, runTransaction, type DocumentReference, type Transaction } from 'firebase/firestore';
import { memberId, type Member } from '../utils/roles';
import { firebaseAppFor } from './firebaseApp';
import { deleteSigned, readMembers, signature } from './members';
import { storageService } from './storageService';

export class AlreadyListedError extends Error {}
type InvitedRole = 'relative' | 'editor';

const database = () => getFirestore(firebaseAppFor(storageService.cloudConfig()!));
/** Transactions fail without a connection instead of waiting for one. */
const change = (email: string, body: (transaction: Transaction, record: DocumentReference) => Promise<void> | void): Promise<void> => {
  const db = database();
  return runTransaction(db, async transaction => { await body(transaction, doc(db, 'members', memberId(email))); }, { maxAttempts: 2 });
};

export const listMembers = (): Promise<Member[]> => readMembers(database());

export const addMember = async (email: string, personId: string, role: InvitedRole): Promise<Member> => {
  const member = { role, personId, addedAt: Date.now() };
  await change(email, async (transaction, record) => {
    if ((await transaction.get(record)).exists()) throw new AlreadyListedError();
    transaction.set(record, { ...member, ...signature() });
  });
  return { email: memberId(email), ...member };
};
export const setMemberRole = (email: string, role: InvitedRole): Promise<void> => change(email, (transaction, record) => { transaction.update(record, { role, ...signature() }); });
export const setMemberPerson = (email: string, personId: string): Promise<void> => change(email, (transaction, record) => { transaction.update(record, { personId, ...signature() }); });
export const removeMember = (email: string): Promise<void> =>
  deleteSigned(fields => change(email, (transaction, record) => { transaction.update(record, fields); }), () => change(email, (transaction, record) => { transaction.delete(record); }));
