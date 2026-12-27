import { describe, expect, it } from 'vitest';
import { memberId, parseMember, permissionsOf } from '../utils/roles';

describe('roles', () => {
  it('compares addresses without capitals and spaces', () => expect(memberId(' Mum@Example.com ')).toBe('mum@example.com'));

  it('reads a member record', () => expect(parseMember('mum@example.com', { role: 'relative', personId: 'p1', addedAt: 5, lastSeenAt: 7, changedBy: 'x' }))
    .toEqual({ email: 'mum@example.com', role: 'relative', personId: 'p1', addedAt: 5, lastSeenAt: 7 }));

  it.each([undefined, null, 'editor', { role: 'boss', personId: 'p1' }, { role: 'editor' }, { role: 'editor', personId: '' }, { role: 'toString', personId: 'p1' }])(
    'gives nobody a role from %j', value => expect(parseMember('a@example.com', value)).toBeNull());

  it('says what each role may do', () => {
    expect(permissionsOf('relative')).toEqual({ edit: false, remove: false, managePeople: false });
    expect(permissionsOf('editor')).toEqual({ edit: true, remove: false, managePeople: false });
    expect(permissionsOf('owner')).toEqual({ edit: true, remove: true, managePeople: true });
  });
});
