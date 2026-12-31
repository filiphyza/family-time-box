# File details (release a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep what a scan's file says in a section of its own, use it at upload, and move file data out of the internal notes.

**Architecture:** An environment-free reader (`utils/fileMetadata.ts`) returns the raw texts of a TIFF, JPEG, PNG or WebP. `utils/fileDetails.ts` turns them into `FileDetails` and into suggestions. On the page the details are part of the photo (`photo.fileDetails`), as notes are; in the cloud they have a record of their own (`photoFiles/{photoId}`). The move is a script for the owner's computer that uses the same code.

**Tech Stack:** TypeScript, React 19, Firebase, Playwright, vitest, esbuild. No new dependency.

**Spec:** docs/superpowers/specs/2026-12-30-file-details-design.md, sections 1 and 2

## Global Constraints

- No names, photo ids, captions or pictures of the family in code, tests, commits or this repository. Tests use invented data.
- Never write to the live archive or change a file in the scan folder. Only `scripts/move-file-details.mjs --apply` writes, and only after the owner's explicit yes.
- The first download stays under 420,000 bytes (`tests-build/loading.spec.mjs`); the limit is not raised. The reader and the section load on demand.
- A guess is never stored as a fact: everything from a file except the comment's date is a suggestion.
- Details are for editors and the owner only. A relative's page neither asks for them nor shows the section.
- Section title: "File details" / "Údaje zo súboru". Suggestion label: "From the file" / "Zo súboru".
- Push, pull request, rules, functions and release only with the owner's yes.

## Review Focus

- The access rule is not published yet, or refuses: all photos still load; only the section is missing. (Task 4)
- A damaged or cut-off file, or metadata with offsets outside the file: the upload goes on without details. (Task 2)
- A page still open on the old version saves notes meanwhile: the details stay. (Task 4)
- A photo rotated, joined, separated or shown with another scan: each scan keeps its own details. (Task 7)
- A line in the notes that mixes file data with a reason ("cca 1965 – odhad podľa účesu"): it stays in the notes. (Task 9)

---

### Task 1: Access rule and change history

**Files:** Modify `firebase/firestore.rules`, `functions/src/history.ts`, `functions/src/index.ts`, `utils/history.ts`, `utils/historyTranslations.ts`, `components/HistoryList.tsx`. Test: `firebase/rules.test.ts`, the vitest files in `functions/test`, `tests/history.spec.mjs`.

**Interfaces:** Produces collection `photoFiles`, record `{ scans: Record<scanId, FileDetails>, changedBy, changedVia }`; history kind `'file'`, `targetId` = photo id, `targets: ['photo:<id>']`; function `historyOfPhotoFiles`.

- [ ] **Step 1: Failing tests.** Rules table: `read`/`list`/`create`/`update` of `photoFiles/p` are allowed for `editors`; delete for `ownerOnly` when marked and for `nobody` when unmarked; a record whose `scans` is not a map, or that is unsigned, for `nobody`; history entries of kind `file` are readable by editors. History: `historyObjects('photoFiles/p', { scans: { s: { comment: 'x' } } })` gives one object `{ kind: 'file', targetId: 'p', targets: ['photo:p'] }`, and a changed comment gives the field `scans.s.comment`.
- [ ] **Step 2:** `npm run test:history`. Expected: the new tests fail. (Rules tests need Java and run on GitHub only.)
- [ ] **Step 3: Implement.** A match block `/photoFiles/{photoId}`: read `isEditor()`; create and update `isEditor() && signed() && request.resource.data.scans is map`; delete `isOwner() && (resource == null || marked())`. Add `'file'` to the kinds that editors may read, to `HistoryKind` and to `EDITOR_HISTORY`; add `photoFiles` to `HISTORY_COLLECTIONS`. `HistoryList` shows the field without `scans.<id>.`.
- [ ] **Step 4:** `npm run test:history`, `npx tsc --noEmit`, `tests/history.spec.mjs`. Expected: pass.
- [ ] **Step 5:** Commit "Rule and history for file details".

### Task 2: Reading a file's metadata

**Files:** Create `utils/fileMetadata.ts`, `utils/exif.ts`, `utils/xmp.ts`. Modify `utils/photoCommentDates.ts` (its comment decoding moves here and is shared). Test: `tests/file-metadata.spec.mjs`, helper `tests/metadata-files.mjs`, which builds the test files.

**Interfaces:** Produces
```ts
// utils/fileMetadata.ts
export interface FileMetadata {
  title?: string; comment?: string; subject?: string; author?: string; keywords: string[]; software?: string;
  taken?: string;                                  // 'YYYY-MM-DDTHH:mm:ss', only with a camera maker
  camera?: { make: string; model?: string };
  gps?: { latitude: number; longitude: number };
  pixels?: { width: number; height: number }; dpi?: { x: number; y: number };
}
export const readFileMetadata: (bytes: Uint8Array) => FileMetadata;   // never throws; unreadable: { keywords: [] }
// utils/exif.ts – offsets are relative to the TIFF header
export interface ExifEntry { tag: number; type: number; count: number; offset: number }
export interface ExifBlock { bytes: Uint8Array; littleEndian: boolean; main: Map<number, ExifEntry>; exif?: Map<number, ExifEntry>; gps?: Map<number, ExifEntry>; next: number }
export const readExif: (bytes: Uint8Array) => ExifBlock | null;
// utils/xmp.ts
export const readXmp: (packet: string) => Map<string, string[]>;      // 'dc:subject' → values, entities decoded
```
Precedence per text: Windows tags (0x9C9B title, 0x9C9C comment, 0x9C9D author, 0x9C9E keywords split at `;`, 0x9C9F subject), then XMP, then IPTC (2:5, 2:120, 2:25, 2:80), then ImageDescription/UserComment. Keywords: all sources joined, without repeats. Containers: TIFF (tags 700 and 33723 too), JPEG APP1/APP13, PNG `eXIf`/`iTXt`, WebP `EXIF`/`XMP `. Whole files are not copied: only the metadata parts are read.

- [ ] **Step 1: Failing tests**, one each: title, comment and keywords with Slovak letters from a TIFF in both byte orders; the same from a JPEG with EXIF only, XMP only, IPTC only; Windows' comment wins over XMP's; keywords of both without repeats; `taken` missing without a maker, present with one; GPS south and west negative; 300 dpi in inches and 118 per cm give the same `dpi` within 1; PNG and WebP; a file cut at every 64th byte and one with offsets beyond its end never throw and return within a second; a directory that points to itself ends.
- [ ] **Step 2:** Run them. Expected: FAIL, the module is missing.
- [ ] **Step 3:** Implement. `tiffCommentDate` keeps its signature and results.
- [ ] **Step 4:** Run them with `photo-comment-dates.spec.mjs` and `tiff-upload.spec.mjs`. Expected: pass.
- [ ] **Step 5:** Commit "Read titles, comments and keywords from image files".

### Task 3: What the texts mean

**Files:** Create `utils/fileDetails.ts`. Modify `types.ts`, `utils/photoCommentDates.ts`. Test: `tests/file-details.spec.mjs`.

**Interfaces:** Consumes `FileMetadata`. Produces
```ts
// types.ts
export interface FileDetails {
  fileName: string; path?: string; originalScan?: string; printSize?: string; printSizeCalculated?: true; back?: string;
  title?: string; comment?: string; subject?: string; author?: string; keywords?: string[];
  taken?: string; camera?: { make: string; model?: string }; gps?: { latitude: number; longitude: number };
  byClaude?: true;                                  // title and comment written by the scan agent
}
// Photo: fileDetails?: Record<string, FileDetails>;  by scan id; editors only
// Photo.autoSuggestions gets file?: boolean;         the name in the file still waits for the faces

// utils/fileDetails.ts
export const FROM_FILE = 'file';                    // AiMetadataValue.suggestedBy
export const EDITABLE = ['path', 'originalScan', 'printSize', 'back'] as const;
export const toFileDetails: (metadata: FileMetadata, fileName: string) => FileDetails;
export const keywordParts: (keywords?: string[]) => { place?: string; people: string[]; series?: string; printSize?: string; originalScan?: string; estimated: boolean; photoId?: string; other: string[] };
export const suggestionsFromFile: (details: FileDetails) => Pick<Photo, 'dateOfPhoto' | 'description'> & Partial<Pick<Photo, 'location' | 'unconfirmed' | 'aiMetadata'>>;
export const detailsOfShownScan: (photo: Photo) => FileDetails | undefined;
export const namesNotOnPhoto: (photo: Photo, details: FileDetails) => string[];
// utils/photoCommentDates.ts
export const parseCommentDate: (comment: string) => { date: string; unsure: boolean; rest: string } | undefined;
```
`shownScanId` moves from `services/scanStorage.ts` to `utils/fileDetails.ts` and is exported there.

- [ ] **Step 1: Failing tests.** `"cca 1990 – Na dvore"` → date 1990, unsure, rest "Na dvore"; also "ca", "okolo", "~", "asi", "1990?"; "asi" beside another word than the date does not count; `dátum odhadnutý` marks a plain "1990"; "1990" alone is sure; a camera date is used only when the comment has none, and then as a suggestion with `suggestedBy: 'file'`; two places → no suggestion; title wins over the comment's rest; no title and a comment that is only a date → no description; "Formát: 9x13 cm (podľa skenu)" → `9 × 13 cm`; 1063 × 1535 px at 300 dpi → `9 × 13 cm`, calculated; at 96 dpi → none; software "metadata by Claude" → `byClaude`; keywords are kept in full and in order.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Dates and suggested values use the present `aiMetadata` shape: value on the photo and in `aiMetadata[field]`, `sourcePhotoIds: []`.
- [ ] **Step 4:** Run. Expected: pass; `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit "Turn a file's texts into details and suggestions".

### Task 4: Storing the details

**Files:** Modify `utils/privateNotes.ts` (`PHOTO_FILES = 'photoFiles'`, `withFiles(record, stored)`), `services/storageService.ts`, `utils/photoChanges.ts`, `scripts/upload-archive-to-firebase.mjs`. Test: `tests/file-details-storage.spec.mjs`, extended `tests/private-notes.spec.mjs`; `tests/firestore-server.mjs` learns the collection.

**Interfaces:** Consumes `Photo.fileDetails`. Produces `StorageAdapter.savePhoto` that writes details to `photoFiles/{id}` by field (`scans.<scanId>.<field>`, merge) and never to `photos/{id}`; browser and folder archives keep them in the photo.

- [ ] **Step 1: Failing tests.** A new cloud photo writes both records in one batch and `photos/{id}` holds no `fileDetails`; editing "Back" writes only that field; two pages editing different fields both survive; saving notes from an old page leaves the details; a relative's page never requests `photoFiles`; a refused read of `photoFiles` still shows all photos and logs one warning; deleting a photo deletes its details; browser and folder archives reload with details.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement next to the notes code. A refused or failed read of details gives none and sets `detailsUnavailable` on the adapter, so nothing is saved over details the page has not seen.
- [ ] **Step 4:** Run with `private-notes`, `roles`, `scan-storage`, `browser-storage`, `archive-folder`. Expected: pass.
- [ ] **Step 5:** Commit "Store file details in a record of their own".

### Task 5: Upload

**Files:** Modify `utils/imageUploadCore.ts`, `utils/imageUpload.ts`, `App.tsx` (`handleFileUpload`), `components/PhotoEditor.tsx` (`handleAddScan`), `services/scanStorage.ts` (`NewScan`), `utils/automaticPhotoSuggestions.ts`, `hooks/useAutomaticPhotoSuggestions.ts`, `components/AiSuggestionBadge.tsx` and its texts. Test: `tests/file-upload-details.spec.mjs`, extended `automatic-photo-suggestions.spec.mjs`.

**Interfaces:** `PreparedUpload` gets `details?: FileDetails`; a new photo is saved with `fileDetails: { [`${id}-legacy-v1`]: details }` and `suggestionsFromFile(details)`. `fileFace(photo, familyPeople): { name: string; personId: string; face } | null` in `utils/automaticPhotoSuggestions.ts`.

- [ ] **Step 1: Failing tests**, in manual and automatic mode: a TIFF with title, place and "cca 1990" gives an unsure date and two violet suggestions "From the file", counted in Review; confirm and dismiss work as for other suggestions; "Osoba: Eva Vzorová" with one such person in the tree and one found face gives a suggested name, once, also after a reload, and not again after it is dismissed; with two faces, two namesakes or two names it gives none; an unreadable file uploads as before; "Add scan" stores details for the new scan and changes no field of the photo; a document page is unaffected.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The reader loads with `loadOnDemand`; if it cannot load, the upload goes on without details. `autoSuggestions.file` is true only when the file has exactly one name, and turns false once the faces are known.
- [ ] **Step 4:** Run with `tiff-upload`, `new-uploads`, `upload-progress`, `review-mode`. Expected: pass.
- [ ] **Step 5:** Commit "Uploads use what the file says".

### Task 6: The section in the editor, and search

**Files:** Create `components/FileDetailsSection.tsx`, `utils/fileDetailsTranslations.ts` (English, Slovak). Modify `components/PhotoEditor.tsx` (below the notes), `App.tsx` (search texts). Test: `tests/file-details-section.spec.mjs`.

**Interfaces:** `<FileDetailsSection photo language onChange={(field, value) => void} onAddPerson={(name) => void} />`, loaded with `lazyView`.

- [ ] **Step 1: Failing tests.** Closed at first, opens with Enter, `aria-expanded` follows; empty fields are absent except the four editable ones; a calculated size reads "about 9 × 13 cm"; "added by Claude" stands beside such a comment; editing "Text on the back" is saved when the field is left and undone by Escape; "Add to photo" adds the person and the name leaves the list; search finds a word that is only in the file's comment; relatives have neither section nor hit; no sideways scrolling at 375 px with a long path; switching the shown scan switches the details.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with the look of the "AI suggestions" fold in the same panel.
- [ ] **Step 4:** Run with `notes-keys-unconfirmed`, `mobile-photo`, `search-and-keyboard`. Expected: pass.
- [ ] **Step 5:** Commit "File details section".

### Task 7: Details follow their scan

**Files:** Modify `services/scanStorage.ts`, `utils/joinPhotos.ts`. Test: extended `join-photos.spec.mjs`, `scan-storage.spec.mjs`, `rotate.spec.mjs`.

**Interfaces:** `StorageAdapter.copyFileDetails(from: { photoId: string; scanId: string }, to: { photoId: string; scanId: string }): Promise<void>`; does nothing when there are none.

- [ ] **Step 1: Failing tests.** Rotating gives the scan a new id, and the details are there under it; joining brings the details of every scan of the removed photo, also where a scan had to get another id; an interrupted join finished later has them once; "Make it a photo of its own" takes its details along; "Delete scan" deletes only that scan's; `samePhoto` does not call a photo changed because of details alone.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement in the present order: copy, then the record that names the scan, then remove.
- [ ] **Step 4:** Run with `join-photos-screen`, `replace-original`. Expected: pass.
- [ ] **Step 5:** Commit "File details stay with their scan".

### Task 8: Check with the real scans (reading only)

**Files:** Create `scripts/check-file-details.mjs` (`--folder`, `--sample 300`, `--out` outside the repository).

- [ ] **Step 1:** The script bundles `utils/fileMetadata.ts` with esbuild, as `check-duplicates.mjs` does, reads a sample across all year folders and compares title, comment and keywords with what Windows shows (`Shell.Application` properties, through PowerShell). In parts that each take about a minute.
- [ ] **Step 2:** Run on the owner's scan folder. Expected: 300 of 300 the same. Each difference is examined and, when the reader is wrong, becomes a test with invented data in Task 2's file.
- [ ] **Step 3:** Commit the script "Compare read file details with Windows" (no results in it).

### Task 9: Moving file data out of the notes

**Files:** Create `utils/fileDetailsMove.ts`, `scripts/move-file-details.mjs`. Test: `tests/file-details-move.spec.mjs`.

**Interfaces:**
```ts
export const diskPath: (notes: string) => string | undefined;          // the newest place named: 'Nové umiestnenie súboru' before 'Súbor na disku'
export const planMove: (notes: string, fromFile: FileDetails) => { notes: string; details: FileDetails; removed: { line: string; why: 'in details' | 'says nothing' }[]; kept: string[] };
```
Rules for `planMove`:
1. Blocks are separated by empty lines. Only blocks starting with "Metadáta zo súboru (doplnil Claude", "Nové umiestnenie súboru" or "Kontext z archívu (doplnil Claude" are looked at. A block on one line is split at " – " before a known label.
2. Known labels: Súbor na disku, Komentár zo súboru, Názov, Dátum, Miesto, Formát, Osoby, Osoby / mená, Text na rube, Rub, Zadná strana, Kľúčové slová. In "Kontext z archívu" only Súbor na disku, Formát, Kľúčové slová, Komentár zo súboru and Text na rube.
3. A known line goes only when its whole value is in the file details or says nothing ("neuvedené", "nemenované", "žiadny", "rub nebol skenovaný", "rub nebol naskenovaný", "nenaskenovaná"). A date with a reason, a name with a remark or a differing title stays.
4. Text about the back goes to `back`; two different texts are joined with a line break. "krátky popis doplnil Claude" sets `byClaude`.
5. A heading goes when nothing is left under it. All other text stays, character for character.

- [ ] **Step 1: Failing tests**, with invented notes: a one-line and a many-line block that go completely; "Dátum: cca 1965 – odhad podľa účesu" stays under its heading; a place that differs from the file stays; the newest path wins; "Hodnotenie z revízie" and "Otvorené otázky" stay; a paragraph by a person between two blocks is unchanged, also with odd spaces; notes without such blocks come back identical; running it on its own result changes nothing; every old line is in the new notes or in `removed`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `planMove`, then the script: `--key`, `--folder`, `--report <file>` (default, writes nothing to the archive), `--apply`, `--restore <backup>`. The report has totals, 20 photos before and after chosen across the kinds of blocks, photos whose file is missing, and all kept lines of known blocks by label. `--apply` saves all old notes next to the key first, then per photo one transaction that writes notes and details, only if the notes are still those of the report and no person has edited the details; signed `script`. `--restore` puts back notes that are unchanged since the move, and removes the details it wrote.
- [ ] **Step 4:** Run the tests, then the script as a report on the live archive (reading only). Expected: "lines unaccounted for: 0".
- [ ] **Step 5:** Commit "Move file data out of the notes" (no report in it).

### Task 10: Finish

- [ ] **Step 1:** Write `FILE_DETAILS.md` (what is kept, who sees it, the move, order of publishing) and update `mcp/README.md` where it speaks of notes.
- [ ] **Step 2:** `npx tsc --noEmit`, `npm run mcp:test`, `npm run test:history`, all browser tests in two halves on ports 3370 and 3371, then the built-site tests alone. Expected: all pass, first download below 420,000 bytes.
- [ ] **Step 3:** Whole-branch review; fix what matters with a failing test first.
- [ ] **Step 4:** Stop for the owner's yes: upload and pull request; then rules; then functions; then the app; then, after they have seen the report, the move. A look at the live app after each.
