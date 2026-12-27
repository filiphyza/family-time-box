# User Roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Relatives can browse the hosted archive and suggest corrections, editors can edit, and only the owner can delete and manage people, with a server-written history of every change.

**Architecture:** One Firestore record per person (`members/{email}`) holds the role and the id of that person in the family tree. Security rules enforce it; the app reads it after sign-in and hides what the role cannot do. Suggestions are records in `suggestions/{id}`, applied to the archive by an editor's own save. Every save is signed (`changedBy`, enforced by the rules); a Cloud Function writes the difference to `history/{id}`, and a nightly run fills gaps.

**Tech Stack:** React 19, TypeScript, Firebase 12 (Auth, Firestore, Storage), Playwright, vitest, Firebase emulators.

**Spec:** `docs/superpowers/specs/2026-12-27-user-roles-design.md`

## Global Constraints

- Role names in data and code: `relative`, `editor`, `owner`. Slovak labels: Príbuzný, Editor, Vlastník.
- Member ids and all address comparisons use the trimmed, lowercase address.
- Every member has a `personId`, the id of a person in `archive/familyTree`. Their name is always read from the tree with `personLabel`, never stored on the member.
- Seeing the tree from the member's place is display only: `tree.rootId` is never saved with the viewer's id.
- Local and folder archives behave exactly as today.
- Every text in `en` and `sk`. No third-party URLs. Nothing may cover the photo: tools go in the rows above or below it.
- First download: at most 420,000 bytes gzipped, currently about 417,000; the sign-in page loads exactly one script. New screens are lazy (`components/lazyViews.tsx`). Do not raise the limit without asking.
- No real family addresses in code, tests or commits (public repo): use `@example.com` / `@example.invalid`.
- The PC has no Java, so emulator tests run in CI only. Do not report them as passing until CI has.
- Nothing is deployed and no live data is changed before the owner says yes (Task 11).
- Every write to `photos`, `documents`, `archive/*` and `members` carries `changedBy` (address, or `server`) and `changedVia` (`app`, `claude`, `server`). A new write path without them is refused by the rules.
- An AI key never appears in `history`, in logs or in test output.

## Review Focus

1. An address typed with capitals or spaces (`Mum@Example.com `) must still match its member record: Tasks 1, 7.
2. A suggestion whose photo, document or person has since been deleted must be dismissible and not crash the review: Task 5.
3. A recorded value that changed after the suggestion was sent: the review shows the value as it is now, and confirming writes over the stored record, not an old copy: Task 5.
4. A role changed or a person removed while their app is open: the next refused save shows "you no longer have permission", not a silent loss: Task 3.
5. An email link that is expired, already used, or opened in another browser: a clear message and a way to ask for a new one: Task 6.
6. A change delivered twice, late or out of order: one entry each, in the order the changes were made: Task 9.
7. An editor's tree edit while the tree is shown from their own place must keep the stored `rootId`: Task 4.
8. A member whose tree person is gone still gets in, and sees the tree from its starting person: Task 3.

---

### Task 1: Roles and security rules

**Files:**
- Create: `utils/roles.ts`, `firebase/rules.test.ts`, `firebase/vitest.config.ts`
- Modify: `firebase/firestore.rules`, `firebase/storage.rules`, `firebase.json` (storage emulator, port 9199), `package.json`, `.github/workflows/ci.yml`

**Interfaces — Produces** (`utils/roles.ts`, no Firebase imports):
```ts
export type Role = 'relative' | 'editor' | 'owner';
export interface Member { email: string; personId: string; role: Role; addedAt: number; lastSeenAt?: number }
export interface Permissions { edit: boolean; remove: boolean; managePeople: boolean }
export const permissionsOf: (role: Role) => Permissions;
export const memberId: (email: string) => string; // trimmed, lowercase
export const parseMember: (id: string, value: unknown) => Member | null; // null for an unknown role or a missing personId
```

- [ ] **Step 1: Set up.** `npm i -D @firebase/rules-unit-testing@^5` (version 6 needs Firebase 13). Script `"test:rules": "firebase emulators:exec --only firestore,storage --project demo-ftb \"vitest run --root firebase\""`; add it to the CI job `unit`.
- [ ] **Step 2: Write the failing rules test.** Signed-in people `owner@`, `editor@`, `relative@`, `stranger@example.com`, plus an unverified `editor@` token and a token with the address `Relative@Example.com`. One `it` per row, with `assertSucceeds` / `assertFails`:

| Record | relative | editor | owner |
|---|---|---|---|
| `photos`, `documents`, `archive/familyTree` read | yes | yes | yes |
| `photos` create, update | no | yes | yes |
| `photos` update that changes `originalUrl` | no | no | yes |
| `documents` update leaving fewer `pages` | no | no | yes |
| `archive/familyTree` update leaving fewer `people` | no | no | yes |
| `photos`, `photoIndexes`, `documents`, `archive/*` delete | no | no | yes |
| `photoIndexes`, `archive/treeSuggestions` read, create, update | no | yes | yes |
| `archive/settings` read / write | no / no | yes / no | yes / yes |
| own `members` record get / list all | yes / no | yes / no | yes / yes |
| own `members` record update: only `lastSeenAt` | yes | yes | yes |
| own `members` record update: `role` or `personId` | no | no | no |
| `members` create or update without a `personId` (non-empty text) | no | no | no |
| `members` create, update, delete with role relative or editor | no | no | yes |
| `members` create with, change to, or delete of role owner | no | no | no |
| `suggestions` create with own `by` | yes | yes | yes |
| `suggestions` create with another's `by`, a `byPersonId` other than the one on the sender's member record, an unknown key, or `value` over 2000 characters | no | no | no |
| `suggestions` get and query `by == me` / list all | yes / no | yes / yes | yes / yes |
| `suggestions` create with a `status` other than `waiting` | no | no | no |
| `suggestions` update of only `status`, `decidedBy` (own address), `decidedAt` | no | yes | yes |
| `suggestions` delete: own and waiting / any other | yes / no | yes / no | yes / no |
| any allowed create or update above without `changedBy` = own address (except `suggestions` and `lastSeenAt`) | no | no | no |
| delete of a photo, document or member whose record lacks `deletingBy` = own address | no | no | no |
| `history` read: kinds other than `member`, `settings` / all kinds | no / no | yes / no | yes / yes |
| `history` create, update, delete | no | no | no |
| Storage `photos/x/original`, `documents/x/p_original` create | no | yes | yes |
| Storage overwrite or delete of those originals | no | no | yes |
| Storage `photos/x/restored`, `thumbnail` create, overwrite, delete | no | yes | yes |

  A stranger and the unverified token fail every row. `Relative@Example.com` passes the relative's reads. Rows that expect "yes" send signed records, and set `deletingBy` before deleting.
- [ ] **Step 3: Write the rules.** `role()` reads `members/$(request.auth.token.email.lower())` after checking `email_verified`; Storage uses `firestore.get(/databases/(default)/documents/members/...)`. Keep the 60 MB and `image/.*` limits. An original is a file whose name starts with `original` (photos) or contains `_original` (documents). `access/*` stays closed. A `get` of one's own missing member record must be allowed, so the app can tell "not invited" from "offline".
- [ ] **Step 4: Implement `utils/roles.ts`** with a vitest beside the rules test: `memberId(' Mum@Example.com ') === 'mum@example.com'`; `parseMember('a@example.com', { role: 'boss', personId: 'p1' }) === null`; `parseMember('a@example.com', { role: 'editor' }) === null`; `permissionsOf('editor')` equals `{ edit: true, remove: false, managePeople: false }`.
- [ ] **Step 5: Verify.** `npm run typecheck` passes here; `npm run test:rules` passes in CI. Commit "Roles: relative, editor and owner in the security rules".

### Task 2: Member script

**Files:** Create `scripts/set-members.mjs`, `scripts/test-set-members.mjs`; modify `scripts/upload-archive-to-firebase.mjs` (its `--allow` is removed and points to `set-members.mjs`, since a member needs a link), `package.json`, CI.

**Interfaces — Produces:** `planMembers(allowlist: string[], existing: Record<string, { role: string; personId?: string }>, owner: string, links: Record<string, string>, tree: FamilyTreeData): { members: { id: string; role: 'editor' | 'owner'; personId: string }[]; unlinked: string[] }`, exported for the test. `links` maps an address to a tree person's id.

- [ ] **Step 1: Failing test** (`npm run test:members`, plain Node): the allowlist `['A@Example.com', 'b@example.com']` with owner `a@example.com` gives owner `a@example.com` and editor `b@example.com`; an existing relative `b@example.com` is left alone; an owner missing from the allowlist is still planned; without a link the owner gets the tree's `rootId`; anyone else without a link, or linked to an id not in the tree, is in `unlinked`.
- [ ] **Step 2: Implement.** Arguments `--key`, `--owner <email>` (required), `--links <file>` (JSON, address to person id, kept outside the repo), `--apply`; dry run by default, as in `scripts/migrate-photo-indexes.mjs`. It prints the plan with each person's name and years, and the tree's people with their ids when someone is unlinked. `--apply` refuses while anyone is unlinked. It never changes `access/allowlist`, and is safe to run again.
- [ ] **Step 3: Verify** `npm run test:members` passes. Commit.

### Task 3: The app knows the role

**Files:** Create `services/members.ts`, `tests/roles.spec.mjs`; modify `services/storageService.ts`, `App.tsx`, `services/firebaseApp.ts`, `utils/translations.ts`, `tests/firestore-server.mjs`.

**Interfaces**
- Consumes: Task 1.
- Produces: `storageService.loadMember(): Promise<Member | null>` (an owner without an address for local and folder archives; reads the server, falls back to the offline copy; writes `lastSeenAt` at most once a day and ignores failure). In `App.tsx`: `can: Permissions`, all false until the role is known.
- `utils/roles.ts` also gets `viewedFrom(tree: FamilyTreeData, personId: string | undefined): FamilyTreeData`: the same tree with `rootId` set to that person, or the tree itself when the person is not in it. `App.tsx` gives its result to `getFamilyGroups` and `createPeopleDirectory`.
- Test helper: `serveFirestore(context, data, { role = 'owner', personId = 'me' })` adds a `members` record for whoever signs in, unless `data` has its own.

- [ ] **Step 1: Failing tests:** "a relative sees the photos and no Edit switch"; "someone without a member record sees the denied page with their address"; "offline, the last known role still applies"; "the People filter's sides are those of the linked person"; "a member whose person is not in the tree gets in and sees the starting person's sides"; "a relative's browser asks for neither `photoIndexes`, `archive/settings` nor `archive/treeSuggestions`, and writes nothing to `photos`" (check `server.sent` and `server.commits`); "a save refused after a role change shows the no-permission message and restores the stored value".
- [ ] **Step 2: Load the member before the archive** in `loadData`; `null` sets `cloudGate` to `denied`. Without `can.edit`: skip the loads above, `backfillThumbnails`, and the two background hooks and automatic suggestions (their `enabled`).
- [ ] **Step 3: Map refused saves** (`isPermissionDenied`) to `t.noPermission`: "You no longer have permission to change this. Reload the page." / "Na túto zmenu už nemáte oprávnenie. Obnovte stránku."
- [ ] **Step 4: Sign every save.** `signature(): { changedBy: string; changedVia: 'app' }` in `services/members.ts`, used by every Firestore write in `storageService.ts` and `documentStorage.ts` (also `saveThumbnail`, the tree transaction and its photo and document updates, and shared settings). Deleting first updates `deletingBy`, then deletes. The three fields never reach the app's own objects. Test: "every commit is signed", by going through all of `server.sent` after an edit, a rename in the tree, a document edit and a deletion.
- [ ] **Step 5: Verify.** `npx playwright test tests/roles.spec.mjs` and the existing cloud specs pass. Commit.

### Task 4: Screens follow the role and the person

**Files:** Modify `App.tsx`, `components/ArchiveToolbar.tsx`, `Slideshow.tsx`, `PhotoEditor.tsx`, `DocumentsView.tsx`, `DocumentViewer.tsx`, `DocumentEditor.tsx`, `PageOrganizer.tsx`, `FamilyTree.tsx`, `FamilyFan.tsx`, `SettingsModal.tsx`; test `tests/roles.spec.mjs`.

**Interfaces — Produces:** a prop `can: Permissions` on `DocumentsView`, `FamilyTree`, `PhotoEditor`, `DocumentEditor`, `SettingsModal`. `viewerId?: string` on `FamilyTree`, used through `viewedFrom` for titles, branch colours, the fan, the first selection and centring; `onSave` always gets the tree with its stored `rootId`. `onEdit` of `Slideshow` and `DocumentViewer`, and `onEditingChange` and `onAdd` of `ArchiveToolbar`, become optional: missing means no button.

- [ ] **Step 1: Failing tests, relative:** none of these exist: Upload, Edit switch, Select, Review, Jobs, series editing and dragging; the pencil in the viewer; Add and Edit in documents; in the tree the avatar button, Edit details, Add parent / spouse / child, detach, delete, Suggestions, and "?" cells of the fan that open Add parent. An empty tree shows a text, not the setup form. Settings shows only language, appearance and slideshow. Search, filters, sorting, slideshow and tree navigation work.
- [ ] **Step 2: Failing tests, editor:** can change a date; sees no Delete for a photo, document or person, no Replace original and no Remove page; sees Remove enhanced; AI provider and key fields are replaced by "The owner manages the AI services."
- [ ] **Step 3: Failing tests, person:** a member linked to a cousin of the starting person is "You" / "Vy", sees their own father as "Father", and the tree and the fan open on them; after an editor so linked renames someone, the saved tree still has the original `rootId`; the owner deleting a person who has access is refused with "This person has access to the archive. Change that under People first." / "Táto osoba má prístup do archívu. Najprv to zmeňte v časti Ľudia." (checked against `listMembers()` from `services/members.ts`, which this task adds, before the tree is saved; if the list cannot be loaded, the deletion is refused too).
- [ ] **Step 4: Implement.** `isEditing` becomes `can.edit && editingChosen`, so every existing check follows. Keyboard shortcuts and drag-and-drop upload check `can.edit` too.
- [ ] **Step 5: Verify** at 1280 px in Slovak (toolbar stays on one row) and 375 px. Run `roles`, `slideshow`, `mobile-photo`, `documents`, `family-tree` specs. Commit.

### Task 5: Suggestions

**Files:** Create `utils/familySuggestions.ts`, `services/familySuggestionStorage.ts`, `hooks/useFamilySuggestions.ts`, `components/SuggestCorrection.tsx` (lazy), `components/FamilySuggestionList.tsx`, `tests/family-suggestions.spec.mjs`; modify `App.tsx`, `Slideshow.tsx`, `DocumentViewer.tsx`, `DocumentEditor.tsx`, `DocumentsView.tsx`, `FamilyTree.tsx`, `ReviewPanel.tsx`, `ReviewButton.tsx`, `utils/photoReview.ts`.

**Interfaces — Produces** (keys match the Task 1 rule exactly):
```ts
export type SuggestionField = 'date' | 'location' | 'description' | 'person' | 'name' | 'birthDate' | 'deathDate' | 'other';
export interface FamilySuggestion {
  id: string; kind: 'photo' | 'document' | 'person'; targetId: string; field: SuggestionField;
  value: string; personId?: string; reason?: string; by: string; byPersonId: string; createdAt: number;
  status: 'waiting' | 'confirmed' | 'dismissed'; decidedBy?: string; decidedAt?: number;
}
export const FIELDS_OF: Record<FamilySuggestion['kind'], readonly SuggestionField[]>;
export const parseFamilySuggestion: (value: unknown) => FamilySuggestion | null;
export const applyToPhoto: (photo: Photo, suggestion: FamilySuggestion) => Photo;
export const applyToDocument: (document: ArchiveDocument, suggestion: FamilySuggestion) => ArchiveDocument;
export const applyToPerson: (tree: FamilyTreeData, suggestion: FamilySuggestion) => FamilyTreeData;
// hook
{ suggestions, loadError, send(draft): Promise<void>, confirm(suggestion): Promise<void>, dismiss(suggestion): Promise<void> }
```

- [ ] **Step 1: Failing tests, logic:** a confirmed photo date replaces the value and clears its `aiMetadata` and unconfirmed mark (reuse `withPhotoDetail`); a confirmed person is added once, by `personId` when given (reuse `addPhotoPerson`); a confirmed `birthDate` keeps the person's other details, including `living` and `descriptionName`; a new name goes through `updateFamilyMember`, so photo tags follow; `other` returns the same object; a malformed record parses to `null`.
- [ ] **Step 2: Failing tests, screens:** a relative sends a new year for a photo that has one, sees "Sent. Someone in the family will check it." and the suggestion under "Your suggestions", and can take it back; the photo is unchanged. An editor finds it in Review with sender (the tree person's name, or the address when that person is gone), present and proposed value; Confirm changes the photo and marks the suggestion confirmed; Dismiss only marks it dismissed; the relative then sees "Used" or "Not used". The same once for a document and a person. A suggestion for a deleted photo is listed as "No longer in the archive" with only Dismiss. A photo changed after sending shows its present value, and Confirm keeps the other device's changes to other fields. Offline, sending says "Not sent yet" and keeps what was typed.
- [ ] **Step 3: Implement storage and hook.** Relatives query `by == me`, others read all. Confirm saves through the existing paths first (`storageService.changePhoto`, `documents.update`, `tree.save`), then sets the suggestion's status; if that fails, the suggestion stays waiting and can be confirmed again or dismissed. Review lists only waiting ones.
- [ ] **Step 4: Implement the form.** Dates use `PhotoDateField`, people `PersonPicker`; `value` up to 2000 characters, `reason` up to 500. The button is a text button in the viewer's caption row, not over the photo, and pauses a running slideshow.
- [ ] **Step 5: Add the review type** `relative:suggestion` ("From the family" / "Od rodiny") to `REVIEW_TYPES`. It is first in the queue and on by default, also for devices with a stored choice.
- [ ] **Step 6: Verify** `family-suggestions`, `review-mode`, `review-faces`, `connector-suggestions` specs. Commit.

### Task 6: Sign-in by email link

**Files:** Create `services/emailLink.ts` (loaded only when used), `components/SignInGate.tsx`; modify `App.tsx`, `utils/translations.ts`; tests `tests/email-link.spec.mjs`, `tests-build/loading.spec.mjs`.

**Interfaces — Produces:**
```ts
export const sendSignInLink: (config: FirebaseConfig, email: string) => Promise<void>;
export const finishSignInLink: (config: FirebaseConfig, href: string, email: string) => Promise<User>;
// firebaseApp.ts, in the first download:
export const isSignInLink: (href: string) => boolean; // has mode=signIn and oobCode
```

- [ ] **Step 1: Failing tests** (identity requests answered by the test): asking for a link says "We sent a link to mum@example.com. It may be in spam."; opening it in the same browser signs in without questions; in another browser it asks for the address first; an expired or used link says so and offers a new one; the wrong address says so; afterwards the link's parameters are gone from the address bar; Google sign-in still works.
- [ ] **Step 2: Implement.** The return address is `origin + BASE_URL`, `handleCodeInApp: true`. The address waits in localStorage `ftb-sign-in-email` and is removed after signing in. Handle the link before `loadData` looks for a user. An address that is not invited gets the same "sent" answer; the denied page explains after signing in.
- [ ] **Step 3: Verify** the spec, and `npm run test:csp` (one script on the sign-in page, under 420,000 bytes). If it is over, stop and ask. Commit.

### Task 7: People page

**Files:** Create `components/PeopleSettings.tsx` (lazy); modify `services/members.ts`, `components/PersonPicker.tsx` (a `treeOnly` prop: only people in the tree, no "create"), `components/SettingsModal.tsx`, `utils/translations.ts`; test `tests/people-settings.spec.mjs`.

**Interfaces — Produces:** `addMember(email: string, personId: string, role: 'relative' | 'editor'): Promise<void>`, `setMemberRole(email, role)`, `setMemberPerson(email, personId)`, `removeMember(email)`. Consumes `listMembers(): Promise<Member[]>` from Task 4.

- [ ] **Step 1: Failing tests:** only the owner has the "People" tab; the owner's row has neither role choice, person choice nor Remove; Invite stays disabled until a person in the tree is picked, and a name not in the tree cannot be entered; a person who already has an address can be picked, with a note saying so; changing the person reaches the store; a member whose person is gone shows "Choose who this is"; inviting `Mum@Example.com ` stores `members/mum@example.com` as `relative` with the `personId` and shows a message to copy with the site's address and that address; an invalid or already listed address is refused with a text; changing a role and removing (after confirmation) reach the store; a refused save puts the old role back; someone who never signed in shows "invited".
- [ ] **Step 2: Implement.** Invitation text: "You can now see our Family Time Box: {site}. Sign in with {email}: with Google, or choose 'Email me a link'." / "Už si môžeš pozrieť náš Family Time Box: {site}. Prihlás sa adresou {email}: cez Google, alebo zvoľ „Pošlite mi odkaz“."
- [ ] **Step 3: Verify** the spec at 1280 px and 375 px. Commit.

### Task 8: Claude connector

**Files:** Modify `mcp/src/remote/oauth.ts`, `app.ts`, `adminSource.ts`, `mcp/src/tools.ts`, `mcp/README.md`; tests `mcp/test/remote.test.ts`, `mcp/test/server.test.ts`.

**Interfaces**
- Consumes: `parseMember`, `memberId`, `Role`.
- Produces: `FamilyOAuthProvider.roleOf(email: string | undefined): Promise<Role | null>` (per address, cached one minute; replaces `isAllowed`); `new AdminSource(db, actor, role)`, whose `writer` is undefined for a relative and whose photos and documents then have no `notes`.

- [ ] **Step 1: Failing tests:** move the emulator fixtures from `access/allowlist` to `members`; "a relative can search and view, gets no notes, and `suggest_photo_details` answers that relatives suggest corrections in the app"; "an editor made relative loses writing within a minute"; "a removed member is cut off within a minute".
- [ ] **Step 2: Implement.** Keep the archive cache per address and role. The refusal text in `writerFor` depends on the source, not only on folder archives.
- [ ] **Step 3: Sign its saves.** Hosted: `changedBy` is the person signed in, `changedVia` `claude`. Local (`mcp/src/firestoreSource.ts`, `upload.ts`): the same, which the rules check. Test: each writing tool leaves both fields.
- [ ] **Step 4: Verify.** `npm run mcp:test` passes here, `npm run test:connector-remote` in CI. Commit.

### Task 9: Recording the history

**Files:** Create `utils/history.ts`, `functions/src/history.ts`, `functions/test/history.test.ts`, `scripts/start-history.mjs`; modify `functions/src/index.ts`, `functions/src/archive.ts` (signs its saves as `server`), `scripts/build-functions.mjs` if needed, `package.json`, CI.

**Interfaces — Produces** (`utils/history.ts`, pure):
```ts
export type HistoryKind = 'photo' | 'document' | 'person' | 'family' | 'treeSuggestion' | 'suggestion' | 'member' | 'settings';
export interface HistoryEntry {
  kind: HistoryKind; targetId: string; label: string; // label: a name to show once the object is gone
  targets: string[]; // 'photo:<id>', 'person:<id>'…: where the entry is shown
  action: 'start' | 'created' | 'changed' | 'deleted';
  at: number; by: string | null; byPersonId?: string; // from the member record when the entry is written
  via: 'app' | 'claude' | 'server' | 'script' | 'unknown';
  late?: true; // added by the nightly check
  changes: { field: string; before?: unknown; after?: unknown }[]; record: unknown;
}
export const historyEntries: (path: string, before: object | undefined, after: object | undefined) =>
  Omit<HistoryEntry, 'at' | 'late'>[]; // [] when only ignored fields changed
export const HISTORY_IGNORED: readonly string[]; // thumbnailUrl, thumbnailSource, serverAnalysis, autoSuggestions, isRestoring, taggedAt, lastSeenAt, changedBy, changedVia, deletingBy
```
`functions/src/history.ts`: `recordChange(db, path, before, after, at)` and `catchUp(db)`.

- [ ] **Step 1: Failing tests, pure** (`npm run test:history`, vitest, no emulator): a changed date gives one entry with old and new value; a new preview alone gives none; one save of the tree that renames a person and adds a child gives a `person` entry each and a `family` entry whose `targets` name everyone in that family; a deleted photo keeps its details, with `by` from `deletingBy`; a changed AI key gives `{ field: 'ai.keys.gemini', before: 'set', after: 'set' }`, and neither key appears anywhere in the JSON; a confirmed suggestion has the photo and the suggestion in `targets`.
- [ ] **Step 2: Failing tests, Firestore emulator** (CI, beside `test:connector-remote`): the same change recorded twice gives one entry; two changes recorded in reverse order read back in the order they were made; `catchUp` adds a missed change with `late: true` and a missed deletion, and a second run adds nothing; a tree of 1,000 people is recorded.
- [ ] **Step 3: Implement.** The entry id is made from path, target and the record's `updateTime` (for a deletion, the event's time), with `create`, so the trigger and the nightly run cannot record the same change twice. `catchUp` compares each record with the `record` of its newest entry. Triggers with `retry: true` on `photos`, `documents`, `archive`, `members`, `suggestions`, in the region of the other functions with 256 MiB; the nightly run at 02:41 Europe/Bratislava.
- [ ] **Step 4: `start-history.mjs`** (dry run by default, `--key`, `--apply`) writes a `start` entry for every record without one, and prints the size of the `familyTree` record: if it is over 200 KB, stop and report, since a large record may not fit in a trigger event.
- [ ] **Step 5: Verify** `npm run test:history`, `npm run typecheck`, `npm run build:functions`. Commit.

### Task 10: Showing the history

**Files:** Create `services/history.ts`, `components/HistoryList.tsx`, `components/HistoryDialog.tsx` (lazy), `tests/history.spec.mjs`; modify `PhotoEditor.tsx`, `DocumentEditor.tsx`, `FamilyTree.tsx`, `SettingsModal.tsx`, `utils/translations.ts`, `firestore.indexes.json` (new; `targets` + `at`, `kind` + `at`, `by` + `at`), `firebase.json`.

**Interfaces — Produces:** `loadHistory(filter: { target?: string; by?: string; kind?: HistoryKind }, after?: HistoryEntry): Promise<{ entries: HistoryEntry[]; more: boolean }>`, newest first, 30 at a time. An editor's query names the allowed kinds, or the rules refuse it.

- [ ] **Step 1: Failing tests:** a photo's history shows who (the tree person's name; the address when unknown), when, and "Date: 1950 → 1953"; changes through Claude and automatic ones are marked; "suggested by … , confirmed by …" for a confirmed suggestion; Settings › Change history lists a deleted photo by its label; filters by person and kind work; an editor sees no member or settings entries and a relative no History at all; more than 30 entries load on request; offline shows "The history could not be loaded." with Retry; a local archive has no History button.
- [ ] **Step 2: Implement.** Dates and people read as elsewhere in the app (`formatPartialDate`, person labels); a field without a translation shows its name; long texts fold.
- [ ] **Step 3: Verify** the spec at 1280 px and 375 px, and `npm run test:csp`. Commit.

### Task 11: Guide, full check, going live

**Files:** Modify `FIREBASE_HOSTING.md`.

- [ ] **Step 1: Document** roles, inviting, enabling email links, the history, and the order below.
- [ ] **Step 2: Run everything:** `npm run typecheck`, `npm run build`, `npm run mcp:test`, the offline AI tests, `npm run test:csp`, the full Playwright suite; then open a PR and wait for CI, including the rules and connector tests.
- [ ] **Step 3: Stop and ask the owner** before touching the live archive. Then, in this order, so nobody is locked out:
  1. The owner enables *Authentication → Sign-in method → Email/Password → Email link*.
  2. `set-members.mjs --owner <owner>` as a dry run; the owner says who in the tree each present guest is, which goes into the links file; a dry run with `--links`; the owner checks the list; then `--apply`.
  3. Deploy the functions (connector and history).
  4. `start-history.mjs` as a dry run, then `--apply`.
  5. Deploy the Firestore and Storage rules and the indexes, at a quiet hour. From here a page opened earlier cannot save, because its saves are not signed.
  6. Merge at once, which deploys the site; open pages have to be reloaded.
- [ ] **Step 4: Check live** with a second, non-Google address as Relative: sign in by link, browse, suggest; confirm as owner; a delete sent as Relative is refused. Every one of these steps is in the history with the right person; so is a change made through Claude. Then sign in with a Google account whose address first used a link, and check that both ways still work. Remove the test person.
- [ ] **Step 5: Undo, if needed:** redeploy the previous rules; `access/allowlist` was never changed. History entries stay.
