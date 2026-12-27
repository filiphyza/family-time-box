#!/usr/bin/env node
// Gives everyone on the old allowlist (access/allowlist) a member record: the owner named here becomes
// owner, everyone else editor. Each is linked to a person in the family tree. Only this script makes an owner.
//
//   node scripts/set-members.mjs --key <service-account.json> --owner <email> --links <file>            (dry run)
//   node scripts/set-members.mjs --key <service-account.json> --owner <email> --links <file> --apply    (write)
//
// Options:
//   --links <file>   JSON, address to the id of a person in the tree: { "mum@example.com": "person-id" }.
//                    Keep it out of the repo. Without a link, the owner is the tree's starting person.
//
// Safe to re-run: members who are set up already are left alone. The allowlist is only read, so the
// earlier security rules can be put back at any time.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const memberId = email => email.trim().toLowerCase();
const ROLES = ['relative', 'editor', 'owner'];

/** As the app writes a person: "Ján (1930 - ?)". */
export const personLabel = ({ name, birthDate, deathDate, living }) => {
  const year = date => /^\d{4}/.exec(date || '')?.[0];
  return `${name} (${living && !deathDate && year(birthDate) ? year(birthDate) : `${year(birthDate) || '?'} - ${year(deathDate) || '?'}`})`;
};

/** What to write, and who cannot be written as nobody said who they are in the tree. */
export const planMembers = (allowlist, existing, owner, links, tree) => {
  const ownerId = memberId(owner), inTree = new Set(tree.people.map(person => person.id));
  const linkOf = new Map(Object.entries(links).map(([email, personId]) => [memberId(email), personId]));
  const members = [], unlinked = [];
  for (const id of new Set([ownerId, ...allowlist.map(memberId)])) {
    const known = existing[id], role = id === ownerId ? 'owner' : ROLES.includes(known?.role) ? known.role : 'editor';
    if (known?.role === role && inTree.has(known.personId)) continue;
    const personId = [linkOf.get(id), known?.personId, id === ownerId ? tree.rootId : undefined].find(value => value);
    if (inTree.has(personId)) members.push({ id, role, personId }); else unlinked.push(id);
  }
  return { members, unlinked };
};

const main = async () => {
  const args = process.argv.slice(2);
  const option = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const apply = args.includes('--apply'), owner = option('owner'), linksFile = option('links');
  const keyFile = option('key') || process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!keyFile || !fs.existsSync(keyFile)) {
    console.error('Pass --key <service-account.json> (Firebase console > Project settings > Service accounts > Generate new private key).');
    process.exit(1);
  }
  if (!owner?.includes('@')) { console.error('Pass --owner <email>: who may delete, and manage people and AI keys.'); process.exit(1); }
  const links = linksFile ? JSON.parse(fs.readFileSync(linksFile, 'utf8')) : {};

  const { initializeApp, cert } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  initializeApp({ credential: cert(JSON.parse(fs.readFileSync(keyFile, 'utf8'))) });
  const db = getFirestore();
  const [allowlist, stored, tree] = await Promise.all([db.doc('access/allowlist').get(), db.collection('members').get(), db.doc('archive/familyTree').get()]);
  if (!tree.exists) { console.error('There is no family tree in this archive, so nobody can be linked to a person.'); process.exit(1); }
  const people = tree.get('people') || [];
  const existing = Object.fromEntries(stored.docs.map(doc => [doc.id, doc.data()]));
  const { members, unlinked } = planMembers(allowlist.get('emails') || [], existing, owner, links, { rootId: tree.get('rootId'), people });

  console.log(`${stored.size} members so far, ${members.length} to write.`);
  for (const { id, role, personId } of members) console.log(`  ${id}: ${role}, ${personLabel(people.find(person => person.id === personId))}`);
  if (unlinked.length) {
    console.log(`Not linked to a person in the tree:\n  ${unlinked.join('\n  ')}\nPeople in the tree, for the --links file:`);
    for (const person of [...people].sort((a, b) => a.name.localeCompare(b.name))) console.log(`  ${person.id}  ${personLabel(person)}`);
    if (apply) { console.error('Nothing written: everyone has to be linked first.'); process.exit(1); }
  }
  if (!apply) { console.log('Dry run: nothing written. Add --apply to write.'); return; }

  const batch = db.batch();
  for (const { id, role, personId } of members) {
    batch.set(db.collection('members').doc(id), { role, personId, addedAt: existing[id]?.addedAt || Date.now(), changedBy: 'server', changedVia: 'script' }, { merge: true });
  }
  await batch.commit();
  console.log('Done.');
};

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
