// Who may do what in the hosted archive. firebase/firestore.rules and storage.rules enforce the same.

import type { FamilyTreeData } from '../types';

export type Role = 'relative' | 'editor' | 'owner';
/** `personId`: who this is in the family tree. The name is always read from there. */
export interface Member { email: string; personId: string; role: Role; addedAt: number; lastSeenAt?: number }
export interface Permissions { edit: boolean; remove: boolean; managePeople: boolean }

const PERMISSIONS = new Map<unknown, Permissions>([
  ['relative', { edit: false, remove: false, managePeople: false }],
  ['editor', { edit: true, remove: false, managePeople: false }],
  ['owner', { edit: true, remove: true, managePeople: true }],
] satisfies [Role, Permissions][]);

export const permissionsOf = (role: Role): Permissions => PERMISSIONS.get(role)!;

/** The id of a member's record. */
export const memberId = (email: string): string => email.trim().toLowerCase();

/** null when the record does not say both what someone may do and who they are. */
export const parseMember = (id: string, value: unknown): Member | null => {
  const { role, personId, addedAt, lastSeenAt } = (value ?? {}) as Partial<Member>;
  if (!PERMISSIONS.has(role) || typeof personId !== 'string' || !personId) return null;
  return { email: id, role: role!, personId, addedAt: Number(addedAt) || 0, ...(typeof lastSeenAt === 'number' ? { lastSeenAt } : {}) };
};

export const NO_PERMISSIONS: Permissions = { edit: false, remove: false, managePeople: false };

/** The tree as this person sees it: they are its starting person. Only to show; it is never saved like that. */
export const viewedFrom = (tree: FamilyTreeData, personId: string | undefined): FamilyTreeData =>
  personId && personId !== tree.rootId && tree.people.some(person => person.id === personId) ? { ...tree, rootId: personId } : tree;
