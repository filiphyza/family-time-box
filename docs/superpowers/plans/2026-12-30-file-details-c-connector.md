# Connector and document pages (release c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude can manage series, file details, rescans and its own notes through the connector, and the owner can move a document page to another document.

**Architecture:** As now: pure planning functions in `mcp/src`, one `updatePhoto(id, plan)` per photo with a check for changes in between and a backup, the same tools in the local and the hosted connector. Series rules come from `utils/photoSeries.ts`, so app and connector cannot differ.

**Tech Stack:** TypeScript, MCP SDK, zod, vitest, Playwright.

**Spec:** docs/superpowers/specs/2026-12-30-file-details-design.md, sections 4 and 5

**Needs:** release (a): `FileDetails`, `PHOTO_FILES`, `withFiles`, `toFileDetails`, `suggestionsFromFile`, `readFileMetadata`, `shownScanId`.

## Global Constraints

- Series tools, `set_needs_rescan`, `update_file_details` and `edit_photo_note` save at once. Their descriptions say: only when the user asked for that change, and say what was saved.
- A suggestion never replaces what the family entered. Existing refusals stay.
- Only fields concerned are written, only when nothing changed meanwhile (3 tries), with a backup before.
- Lists: at most 50 photos in one call. One photo's failure never hides the others: the answer has a line for each.
- Editors and the owner only, as now; a relative gets the present refusal.
- No family data in tests or commits.

## Review Focus

- A connection that breaks in the middle of 50 photos: the answer says which are done; the same call again finishes the rest. (Tasks 2, 3)
- Two series with the same name: refused with their ids, never a guess. (Task 2)
- Taking out the cover photo or the last photo of a series. (Task 2)
- A note paragraph that a person edited after Claude wrote it: its text no longer matches, and the edit is refused. (Task 3)
- `rescanOf` a photo that was joined into another since: the pair is made with the photo that is there now. (Task 4)

---

### Task 1: Reading

**Files:** Modify `mcp/src/firestoreSource.ts` (`PHOTO_FIELDS`, loading `photoFiles`, `updatePhoto`), `mcp/src/remote/adminSource.ts`, `mcp/src/archive.ts`, `mcp/src/queries.ts`, `mcp/src/tools.ts`. Test: `mcp/test/queries.test.ts`, `firestore.test.ts`, `remote.test.ts`, `server.test.ts`.

**Interfaces:** `ArchivePhoto` has `series`, `notInSeries`, `needsRescan`, `otherScans`, `mergedIds`, `separateFrom`, `restoredFrame`, `fileDetails`. A patch may have paths `fileDetails.<scanId>.<field>`; both sources write these to `photoFiles/{id}` in the same transaction. `PhotoSearch` gets `series?: string` (id or name) and `needsRescan?: boolean`.

- [ ] **Step 1: Failing tests.** `get_photo` returns `series { id, name, cover }`, `needsRescan`, `fileDetails` of the shown scan and `otherScans [{ scanId, fileName, width, height, needsRescan, fileDetails }]` without addresses; search summaries have series and needs rescanning; both filters; text search finds the file's comment; `photoFiles` that cannot be read leave the photos readable; a notes change leaves the details, and the other way round; a conflict in `photoFiles` alone is tried again.
- [ ] **Step 2:** `npm run mcp:test`. Expected: the new tests fail. **Step 3:** Implement. **Step 4:** Run. Expected: pass. **Step 5:** Commit "Connector reads series, scans and file details".

### Task 2: Series

**Files:** Create `mcp/src/series.ts`. Modify `mcp/src/tools.ts`. Test: `mcp/test/series.test.ts`.

**Interfaces:**
```ts
export const findSeries: (photos: ArchivePhoto[], reference: string) => PhotoSeries;         // id, or a name that only one has; otherwise throws
export const planPutInSeries: (photo: ArchivePhoto, series: { id: string; name: string } | null, move: boolean) => PhotoPatch | null;  // null: nothing to do
export const planEditSeries: (photo: ArchivePhoto, id: string, edit: { name: string; coverId: string } | null) => PhotoPatch | null;
```
Tools: `list_series { text? }`; `create_series { name, photoIds, coverPhotoId?, move? }`; `update_series { series, name?, coverPhotoId?, addPhotoIds?, removePhotoIds?, move? }`; `dissolve_series { series }`. Answer: `{ saved, series: { id, name, photos }, results: [{ photoId, done, reason? }] }`.

- [ ] **Step 1: Failing tests.** Create with one photo; a new series with the name of an existing one is refused and names it; a photo in another series is refused with that series' name, and moved with `move: true`; adding clears `notInSeries` for it, removing sets it; removing the cover leaves the next photo as cover, as the app shows it; removing the last photo says that the series is gone; renaming changes every photo, and the same call again after an interruption finishes it; dissolving keeps the photos; unknown ids are refused before anything is saved; read-only sources refuse.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement over `putInSeries` and `editSeries`; the difference between the photo before and after becomes the patch. **Step 4:** Run. Expected: pass. **Step 5:** Commit "Connector manages photo series".

### Task 3: Details, marks and Claude's own notes

**Files:** Modify `mcp/src/suggestions.ts`, `mcp/src/tools.ts`. Test: `mcp/test/suggestions.test.ts`, `writes.test.ts`.

**Interfaces:**
```ts
export const planFileDetails: (photo: ArchivePhoto, input: { path?: string; originalScan?: string; printSize?: string; back?: string }) => PhotoPatch;  // '' clears
export const planNeedsRescan: (photo: ArchivePhoto, needsRescan: boolean) => PhotoPatch | null;
export const isClaudesParagraph: (paragraph: string) => boolean;   // first line: brackets with "Claude" and a date (22. 12. 2026)
export const planEditNote: (photo: ArchivePhoto, input: { paragraph: string; replacement: string | null; today: string }) => { patch: PhotoPatch; notes: string };
```
`suggest_photo_details` takes `photoId` as now, or `photos: [{ photoId, date?, location?, description?, reason?, basedOnPhotoIds? }]` (1–50), not both. `add_photo_notes` starts its text with "Poznámka (Claude, <day>. <month>. <year>):" unless the text already names Claude so.

- [ ] **Step 1: Failing tests.** 50 at once with one that the family has dated: 49 suggested, one line with the reason; the old single form unchanged; setting and clearing the rescan mark (`false`, not removed); the file's own texts cannot be changed; a paragraph of a person, of a person who only mentions Claude, one that appears twice, and one that is not there are refused; replacing keeps the other paragraphs character for character and writes today's date in the heading; removing leaves no double empty lines; `add_photo_notes` twice with the same text is still refused.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run. Expected: pass. **Step 5:** Commit "Connector edits file details, marks and its own notes".

### Task 4: Uploads and better scans

**Files:** Modify `mcp/src/upload.ts`, `mcp/src/tools.ts`, `types.ts` (`Photo.rescanOf?: string`), `utils/duplicatePairs.ts`, `utils/joinPhotos.ts`, `components/DuplicatesDialog.tsx`, `components/JoinPhotos.tsx`, `utils/duplicateTranslations.ts`, history names. Test: `mcp/test/upload.test.ts`, extended `duplicates-dialog.spec.mjs`, `join-photos-screen.spec.mjs`.

**Interfaces:** `PreparedFile.details: FileDetails` with `path` as given; `upload_photos` gets `rescanOf?: string` (then exactly one path). `DuplicatePair.match: ScanMatch | null`, `DuplicatePair.rescan?: true`.

- [ ] **Step 1: Failing tests.** An upload through the connector stores the same details and suggestions as the same file through the app (one test file, both ways); "cca 1990" is unsure there too; `rescanOf` with an unknown photo or two paths is refused before anything is stored; the pair stands first with "Added as a better scan" / "Pridané ako lepší sken", with and without a match by the check; without a match the join screen works, lists the faces it cannot place before the join, and the names stay on the photo; "Separate shots" ends the pair for good; after the join `rescanOf` is gone; the count on the Duplicates button includes it.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement; `joinQuestions` and `joinPhotos` already take `null`. **Step 4:** Run with `duplicate-check`, `join-photos`. Expected: pass. **Step 5:** Commit "Better scans from the connector".

### Task 5: Moving a document page

**Files:** Create `components/MovePageDialog.tsx` (lazy). Modify `components/PageOrganizer.tsx`, `hooks/useDocuments.ts`, `services/documentStorage.ts`, `utils/documentTranslations.ts`. Test: `tests/move-page.spec.mjs`.

**Interfaces:** `movePage(from: string, pageId: string, to: string): Promise<void>` in `useDocuments`; `DocumentBackend.copyPage(page: DocumentPage, to: string): Promise<DocumentPage>` copies original, enhanced version and preview into the other document's own files. The copy keeps the page's id.

- [ ] **Step 1: Failing tests.** The page is last in the other document with all three pictures, and gone here; deleting the first document afterwards leaves the pictures; a break before, between and after the two writes leaves the page in at least one document, and trying again gives it once (same page id); the last page and a page being enhanced cannot be moved; editors and relatives do not see the action; the list of documents can be searched and used with the keyboard; cloud, browser and folder archives.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement: copy pictures, add the page, then remove it here, then delete the old files. **Step 4:** Run with `documents`, `remove-restored-page`. Expected: pass. **Step 5:** Commit "Move a page to another document".

### Task 6: Finish

- [ ] **Step 1:** Update the connector's instructions, `mcp/README.md` and `FILE_DETAILS.md`; write the text for the scan agent's instructions into the scratch folder for the owner, not into the repository.
- [ ] **Step 2:** `npx tsc --noEmit`, `npm run mcp:test`, `npm run test:history`, `npm run build:functions`, all browser tests in two halves, then the built-site tests alone. Expected: pass.
- [ ] **Step 3:** Whole-branch review and fixes.
- [ ] **Step 4:** Stop for the owner's yes: upload, release of the app, then publishing the hosted connector on its own. Afterwards read one photo and one series through the hosted connector; writing to the live archive only if the owner names a photo for it.
