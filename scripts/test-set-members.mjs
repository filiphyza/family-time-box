import assert from 'node:assert/strict';
import { planMembers, personLabel } from './set-members.mjs';
// Offline checks of who gets which role, and that nobody gets one without a person in the tree.
const tree = { rootId: 'me', people: [{ id: 'me', name: 'Me' }, { id: 'aunt', name: 'Aunt', birthDate: '1950-02-01' }], families: [] };
const allowlist = ['A@Example.com', 'b@example.com'], owner = 'a@example.com', links = { 'B@example.com ': 'aunt' };

assert.deepEqual(planMembers(allowlist, {}, owner, links, tree), {
  members: [{ id: 'a@example.com', role: 'owner', personId: 'me' }, { id: 'b@example.com', role: 'editor', personId: 'aunt' }], unlinked: [],
});
console.log('PASS: the owner is the starting person of the tree, everyone else an editor linked as told.');

assert.deepEqual(planMembers(allowlist, { 'b@example.com': { role: 'relative', personId: 'me' } }, owner, links, tree).members.map(({ id }) => id), ['a@example.com']);
assert.deepEqual(planMembers(allowlist, { 'a@example.com': { role: 'owner', personId: 'me' }, 'b@example.com': { role: 'editor', personId: 'aunt' } }, owner, links, tree), { members: [], unlinked: [] });
console.log('PASS: members who are set up already are left alone.');

assert.deepEqual(planMembers(['b@example.com'], {}, 'A@example.com', links, tree).members[0], { id: 'a@example.com', role: 'owner', personId: 'me' });
assert.deepEqual(planMembers(allowlist, { 'a@example.com': { role: 'editor', personId: 'aunt' } }, owner, links, tree).members[0], { id: 'a@example.com', role: 'owner', personId: 'aunt' });
console.log('PASS: the owner is set also when missing from the allowlist or an editor so far.');

assert.deepEqual(planMembers(allowlist, {}, owner, {}, tree).unlinked, ['b@example.com']);
assert.deepEqual(planMembers(allowlist, {}, owner, { 'b@example.com': 'nobody' }, tree).unlinked, ['b@example.com']);
assert.deepEqual(planMembers(allowlist, { 'b@example.com': { role: 'relative', personId: 'gone' } }, owner, {}, tree).unlinked, ['b@example.com']);
assert.deepEqual(planMembers(allowlist, {}, owner, links, { ...tree, rootId: null }).unlinked, ['a@example.com']);
console.log('PASS: whoever is not linked to a person in the tree is reported.');

assert.deepEqual(planMembers(allowlist, { 'b@example.com': { role: 'relative', personId: 'gone' } }, owner, links, tree).members[1], { id: 'b@example.com', role: 'relative', personId: 'aunt' });
console.log('PASS: linking an existing member again keeps the role.');

assert.equal(personLabel(tree.people[1]), 'Aunt (1950 - ?)');
assert.equal(personLabel({ id: 'x', name: 'X', birthDate: '1960', living: true }), 'X (1960)');
