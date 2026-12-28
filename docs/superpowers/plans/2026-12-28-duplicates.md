# Duplicates, Damaged Scans and Rescans Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the app proposes pictures that are in the archive twice; the owner joins them into one photo that keeps both scans; broken-off scans are marked.

**Architecture:** a background job in an editor's or the owner's browser keeps a small grey copy of each original in `photoIndexes`, picks each photo's 3 most similar ones, and lines those up in a worker. Decisions are fields of the photo records. Every change of scans goes through one transactional step, `StorageAdapter.saveResult`, on the record as it is stored.

**Tech Stack:** React 19, TypeScript, Vite workers, Firestore/Storage, Playwright, Vitest with the Firebase emulators. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-28-duplicates-design.md`

## Global Constraints

- An upload is never refused or held up. Nothing is joined or deleted without the owner's click. Joining deletes no scan.
- Joining, *Add a better scan*, *Show this one*, *Make it a photo of its own*, *Delete this scan*: `can.remove` (owner). *Separate shots*, *Needs rescanning*: `can.edit`. Relatives see none of it.
- Every text in English and Slovak, in a new `utils/duplicateTranslations.ts` (`Record<Language, …>`), so the first download does not carry it. Existing keys that change stay in `utils/translations.ts`.
- New screens load on demand (`components/lazyDialogs.tsx`); `npm run test:csp` keeps its download limit.
- The repository is public: no names, photo ids or pictures of the family in code, tests or commits. The reference lists stay in `E:/Photos/pair-check/reference.json`.
- Tests never touch the live archive. Tests that use a server use the emulators or `tests/cloud-app.mjs`.
- Measured values: shortlist 3 per photo, similarity at least 0.70; shown from 0.55; band at least 5 %.

## Review Focus

- Joining is interrupted (tab closed, connection lost) between two steps: both photos still open, and joining the pair again finishes it. (Task 6)
- The other photo was edited elsewhere while the comparison was open: joining stops with a message and changes nothing. (Task 6)
- A photo in the comparison is deleted or replaced elsewhere: its pairs disappear, the dialog goes on. (Tasks 3, 7)
- Two people with the same name are on the two copies, told apart by tree id: both stay. (Task 5)
- A scan is turned with the rotate buttons after a comparison: old matches are ignored and it is checked again. (Task 3)

## Files

| File | Responsibility |
|---|---|
| `types.ts` | new fields and types |
| `utils/duplicateSearch.ts` | small copies, shortlist, lining up; no browser API |
| `utils/brokenScan.ts` | is a band at an edge one colour; no browser API |
| `utils/scanPlacement.ts` | moves positions between two scans |
| `utils/duplicatePairs.ts` | which pairs wait for a decision; ids of joined photos |
| `utils/joinPhotos.ts` | what two photos become; what has to be asked |
| `workers/grayImage.ts`, `workers/duplicates.worker.ts`, `services/duplicateCheck.ts` | pictures to grey, off the main thread |
| `hooks/useDuplicateCheck.ts` | the background queue |
| `services/scanStorage.ts` | join, add, show, separate, delete a scan, on top of an adapter |
| `components/DuplicatesDialog.tsx`, `JoinPhotos.tsx`, `ScansSection.tsx` | the screens |

---

### Task 1: Finding and lining up

**Files:** Create `utils/duplicateSearch.ts`, `utils/scanPlacement.ts`, `scripts/check-duplicates.mjs`. Modify `types.ts`. Test `tests/duplicate-search.spec.mjs`.

**Interfaces — Produces:**
```ts
// types.ts
export interface GrayCopy { width: number; height: number; data: string } // base64, one byte a pixel, longest side 64
/** Where one scan lies in another. `frame` places points of the outer photo on the inner one, as RestoredFrame does. */
export interface ScanMatch { similarity: number; outer: 'first' | 'second'; frame: RestoredFrame }
export interface DuplicateMatch extends ScanMatch { photoId: string; originalRevision: string } // this photo is 'first'
export interface DuplicateIndex { version: number; originalRevision: string; copy: GrayCopy; matches?: DuplicateMatch[] } // no matches: not compared yet

// utils/duplicateSearch.ts
export const DUPLICATE_VERSION = 1, SHORTLIST = 3, MIN_COPY_SIMILARITY = 0.7, SHOWN_FROM = 0.55;
export const makeCopy: (image: GrayImage) => GrayCopy;
export interface Shortlisted { id: string; similarity: number; turns: 0 | QuarterTurns } // turn the first one so to match
export const createShortlist: () => { set(id: string, copy: GrayCopy): void; delete(id: string): void; nearest(id: string): Shortlisted[] };
export const turnGray: (image: GrayImage, turns: 0 | QuarterTurns) => GrayImage;
/** Without `turns` the best one is found from small copies. Null below MIN_SIMILARITY. */
export const matchScans: (first: GrayImage, second: GrayImage, turns?: 0 | QuarterTurns) => ScanMatch | null;

// utils/scanPlacement.ts
/** Null when the point lies outside the other scan. */
export const placePoint: (point: { x: number; y: number }, match: ScanMatch, from: 'first' | 'second') => { x: number; y: number } | null;
/** The same match with the two scans swapped: for when the second photo is the one that is kept. */
export const flipMatch: (match: ScanMatch) => ScanMatch;
```

- [ ] **Step 1: Write the failing tests** in `tests/duplicate-search.spec.mjs` (Playwright, `page.evaluate` importing the modules; pictures from the seeded painter in `tests/restored-proportions.spec.mjs`):
  - `the same picture is found when cropped, framed, darker or turned`: 30 different pictures; for each variant of picture 7 (cropped to 85 % at a corner; on white paper with an 8 % border; gamma 1.6; each quarter turn) `nearest(variant)[0].id` is picture 7, and `matchScans(...).similarity >= 0.55`.
  - `different pictures are not lined up`: `matchScans(picture 1, picture 2)` is null or below 0.55.
  - `a point moves to the same place on the other scan`: for each variant, both directions, `placePoint` of the painted face is within 1.5 percent of where it was drawn; with `flipMatch` and the other `from` it is the same point.
  - `a point outside the other scan has no place`: a corner of the full picture on the cropped one gives null.
  - `an even picture matches nothing`: a plain grey copy gives `nearest() === []`.
- [ ] **Step 2: Run** `npx playwright test tests/duplicate-search.spec.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** The shortlist compares 16x16 pictures by normalized correlation: the whole of one, in 4 turns, with 15 parts of the other: sizes (width, height) 1x1, 0.85x0.85, 1x0.85, 0.85x1, each shortened side placed at 0, 0.5 and 1 of the free space. Both directions; the best counts. All vectors in one `Float32Array`, since it runs for 1,657 photos. `matchScans` turns the *first* scan, runs `alignImages` both ways round, and keeps the more similar one; when the turned scan is the picture inside, turn the *second* one the other way instead and measure again, so that the outer scan is always the turned one, as `RestoredFrame.turns` means it. `placePoint` must not clamp (`toRestored` does): compute, then null when outside 0–100.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Measure on the real pictures.** `scripts/check-duplicates.mjs --previews <folder> --reference <reference.json>`: reads `<id>.jpg` previews from a folder (jpeg-js), runs shortlist and lining up in worker threads, prints how many reference pairs are shown, how many pairs altogether, and the time; writes nothing but `--out <file>`. It says so and stops when a preview is no JPEG. The previews of 2026-12-28 are in `E:/Photos/pair-check/previews`. Expected with them: at least 36 of 38, at most 150 altogether (estimate: 95). If either is missed, stop and report the numbers to the owner.
- [ ] **Step 6: Commit** `Duplicates: find likely pairs and line them up`.

### Task 2: Broken-off scans and the new mark

**Files:** Create `utils/brokenScan.ts`, `utils/duplicateTranslations.ts`. Modify `types.ts`, `utils/imageUpload.ts`, `App.tsx` (upload, summary, filter), `components/PhotoEditor.tsx`, `components/PhotoCard.tsx`, `components/ArchiveToolbar.tsx`, `utils/archiveFilters.ts`, `utils/filterIds.ts`, `utils/route.ts`, `utils/historyTranslations.ts`. Test `tests/needs-rescan.spec.mjs`, `tests/addresses.spec.mjs`.

**Interfaces — Produces:**
```ts
// types.ts, Photo:   needsRescan?: boolean; // about the shown scan; false: switched off by hand
// types.ts, FilterState:   rescan?: boolean;   utils/filterIds.ts, FilterIds:   rescan?: boolean  → address part "rescan"
// utils/imageUpload.ts, PreparedUpload:   brokenOff?: boolean
/** `tolerance` 0: any one colour. Above 0 (JPEG): only black, up to that value. */
export const isBrokenOff: (pixels: { width: number; height: number; rgba: ArrayLike<number> }, tolerance?: number) => boolean;
export const BROKEN_BAND = 0.05, JPEG_BLACK = 6;
```

- [ ] **Step 1: Write the failing tests:**
  - `a black band at any edge counts, a thin one or a dark picture does not`: 200x100 noise with exact black over the last 5 rows → true; 4 rows → false; the same at top, left and right; black with values up to 6 → false at tolerance 0, true at 6; a white band of 10 rows → true at 0, false at 6; an entirely black picture → true.
  - `a broken-off TIFF is uploaded, marked and announced` (make the TIFF with `UTIF.encodeImage`, as `tests/tiff-upload.spec.mjs` does): the photo is saved, `needsRescan === true`, and the upload notice contains `1 scan looks incomplete`.
  - `the mark is switched off for good`: untick *Needs rescanning*, reload: stored value `false`, no mark on the tile.
  - `the filter shows marked photos only and the address keeps it`: `?page=photos&rescan` after reload shows 1 of 3 photos; *Clear filters* removes it. For a relative (`tests/cloud-app.mjs`) the address is accepted and filters nothing, and neither switch, mark nor filter is there.
- [ ] **Step 2: Run** `npx playwright test tests/needs-rescan.spec.mjs tests/addresses.spec.mjs`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** TIFFs are checked on `DecodedTiff.rgba` at tolerance 0, before JPEG. Other files are checked in Task 3. The switch sits under the restore section of the editor; the tile mark shows only while editing. The notice stays until dismissed when a scan looks incomplete.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Try the real scans:** all 10 `brokenOffScans` of the reference list give true and 50 other TIFFs from the same folders false, with a throw-away script outside the repository. Expected: `10/10, 0/50`.
- [ ] **Step 6: Commit** `Scans that break off are marked for rescanning`.

### Task 3: The background check

**Files:** Create `workers/grayImage.ts` (take `gray` out of `workers/restorationFit.worker.ts`), `workers/duplicates.worker.ts`, `services/duplicateCheck.ts`, `hooks/useDuplicateCheck.ts`, `utils/duplicatePairs.ts`. Modify `types.ts`, `utils/photoIndexes.ts`, `services/storageService.ts`, `services/browserPhotoStorage.ts`, `App.tsx`, `components/JobsPopup.tsx`. Test `tests/duplicate-check.spec.mjs`.

**Interfaces — Consumes:** Task 1; `isBrokenOff`. **Produces:**
```ts
// types.ts, Photo:   duplicateCheck?: DuplicateIndex;   separateFrom?: string[];   mergedIds?: string[]
// utils/photoIndexes.ts: 'duplicateCheck' joins PHOTO_INDEX_FIELDS, withoutIndexes and indexesOf
// StorageAdapter and storageService, like savePhotoSimilarity:
saveDuplicateCheck(photo: Photo, index: DuplicateIndex | null): Promise<void>;

// services/duplicateCheck.ts
export const createDuplicateChecker: () => {
  read(photo: Photo, signal?: AbortSignal): Promise<{ copy: GrayCopy; brokenOff: boolean }>;
  match(first: string, second: string, turns?: 0 | QuarterTurns, signal?: AbortSignal): Promise<ScanMatch | null>; // addresses of pictures
  dispose(): void;
};
/** The preview when it shows the original, otherwise the original. */
export const comparedPicture: (photo: Photo) => string;

// utils/duplicatePairs.ts
export interface DuplicatePair { first: Photo; second: Photo; match: ScanMatch }
export const waitingPairs: (photos: Photo[]) => DuplicatePair[]; // most similar first, each pair once
/** The id a joined photo has now; other ids unchanged. */
export const currentPhotoId: (photos: Photo[]) => (id: string) => string;

// hooks/useDuplicateCheck.ts: same options and result as useBackgroundPhotoSimilarity, plus
onBrokenOff: (photo: Photo) => Promise<void>;
```

- [ ] **Step 1: Write the failing tests:**
  - `pairs`: a match below 0.55, one whose `originalRevision` differs from either photo's present one, one to a missing photo, and one in `separateFrom` of either photo (also through `mergedIds`) are left out; A→B and B→A give one pair, with the higher similarity.
  - `the check finds a second scan and saves what it found`: 6 photos, two of one picture; after the job `waitingPairs` has 1 pair, every photo has `matches`, and after a reload nothing is computed again.
  - `a new upload is compared with the archive, not the archive with itself`: count `match` calls after adding one photo: at most 3.
  - `it stops and goes on`: pause after 2 photos, reload, resume: only the other 4 are read.
  - `a turned photo is checked again`.
  - `a black band in a JPEG marks a new photo, not one from before`: uploadDate before `RESCAN_CHECK_FROM` gets no mark; a photo with `needsRescan: false` stays.
  - `the Jobs window shows the check`: `2 / 6`, *Pause* and *Resume*.
  - `relatives run no check`, and `no family details change`: signed fields and history-relevant fields of the records are the same after the job.
- [ ] **Step 2: Run** `npx playwright test tests/duplicate-check.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Copy the queue of `hooks/useBackgroundPhotoSimilarity.ts` (pause key `ancestry-lens-duplicates-paused`). Two passes: first a copy for every photo without a valid one, then matches for every photo without them, newest upload first in both; the second pass starts only when the first has nothing left. Previews are 640 px and enough for the 384 px the lining up uses. `RESCAN_CHECK_FROM = Date.UTC(2026, 11, 29)`; the mark is saved through `storageService.changePhoto`, only while `needsRescan` is still undefined there. Valid means: `version`, and `originalRevision` equal to `similaritySourceRevision(photo)`. App enables it like the similarity job, after that job is idle, so only one of them loads pictures.
- [ ] **Step 4: Run** the same command, and `tests/background-photo-similarity.spec.mjs tests/similarity-index-storage.spec.mjs tests/restored-proportions.spec.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `Duplicates: check photos in the background`.

### Task 4: Comparing

**Files:** Create `components/DuplicatesDialog.tsx`. Modify `components/lazyDialogs.tsx`, `utils/route.ts`, `utils/photoChanges.ts`, `components/PhotoEditor.tsx`, `App.tsx`. Test `tests/duplicates-dialog.spec.mjs`.

**Interfaces — Consumes:** `waitingPairs`, `placePoint`. **Produces:**
```ts
export const DuplicatesDialog: React.FC<{ pairs: DuplicatePair[]; only?: ReadonlySet<string>; canJoin: boolean; language: Language;
  onSeparate(pair: DuplicatePair): Promise<void>; onJoin(pair: DuplicatePair): void; onClose(): void }>;
export const withSeparate: (photo: Photo, otherId: string) => Photo;    // utils/duplicatePairs.ts
export const withoutSeparate: (photo: Photo, otherId: string) => Photo;
// Route.duplicates?: boolean → "?page=photos&duplicates", a level of its own in routeLevels
```
`separateFrom` and `mergedIds` join `LIST_FIELDS`, so two people's decisions add up.

- [ ] **Step 1: Write the failing tests:**
  - `the button counts pairs and is gone when none wait` (*Duplicates*, beside *Review*, editors and owner only).
  - `separate shots is remembered for everybody`: click, reload: no pair; the editor of either photo lists the other under *Separate shots* with *Compare again*, which brings the pair back.
  - `later goes on and keeps the pair`: 2 pairs, *Later* shows `2 of 2`, reload shows `1 of 2`.
  - `faces are cut from the same spots`: with faces on the first photo only, both sides show as many cut-outs; with none, no row.
  - `an editor cannot join`: *Same picture* disabled, text `Only the owner can join photos`.
  - `a pair whose photo was deleted meanwhile is skipped`.
  - `the notice after an upload`: `1 new photo looks like one you already have`, *Compare* opens the dialog with that pair only.
  - `Back closes the dialog`; at 390 px the pictures are one above the other without sideways scrolling.
- [ ] **Step 2: Run** `npx playwright test tests/duplicates-dialog.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Originals are loaded for the pair on screen only; their natural size is the size shown. Cut-outs use `FaceCutout` with the faces of `faceRecognition` of both photos, each spot once, the 6 largest. One zoom and position for both pictures, moved through `placePoint`.
- [ ] **Step 4: Run** the same command and `tests/addresses.spec.mjs`. Expected: PASS.
- [ ] **Step 5: Look at it** in the browser at desktop and phone size, both languages, both themes.
- [ ] **Step 6: Commit** `Duplicates: compare two photos side by side`.

### Task 5: What two photos become

**Files:** Create `utils/joinPhotos.ts`. Modify `types.ts`. Test `tests/join-photos.spec.mjs`.

**Interfaces — Produces:**
```ts
// types.ts
export interface ScanRef { id: string; originalUrl: string; fileName: string; width: number; height: number; needsRescan?: boolean; restoredUrl?: string; restoredFrame?: RestoredFrame } // stored addresses
// Photo:   otherScans?: ScanRef[]

// utils/joinPhotos.ts; `kept` is the photo whose scan is shown, 'first' in `match`
export type JoinField = 'dateOfPhoto' | 'location' | 'description' | 'notes' | 'series';
export interface FaceConflict { keptTagId: string; removedTagId: string }
export interface JoinQuestions { fields: JoinField[]; faces: FaceConflict[]; unplaced: FaceTag[] }
export interface JoinChoices { fields: Partial<Record<JoinField, 'kept' | 'removed' | 'both'>>; faces: Record<string, 'kept' | 'removed'> } // by removedTagId; 'both' for description and notes
export const joinQuestions: (kept: Photo, removed: Photo, match: ScanMatch | null) => JoinQuestions;
export const preselected: (kept: Photo, removed: Photo, fields: JoinField[]) => JoinChoices['fields'];
export const joinPhotos: (kept: Photo, removed: Photo, match: ScanMatch | null, choices: JoinChoices, scans: ScanRef[]) => Photo;
/** faceTags and rejectedFaces after the shown scan changed; those without a place are left out. */
export const movePhotoPositions: (photo: Photo, match: ScanMatch, from: 'first' | 'second') => Pick<Photo, 'faceTags' | 'rejectedFaces'>;
```

- [ ] **Step 1: Write the failing tests**, one per row of "Rules for joining" in the spec, named after the row. Values that settle doubts:
  - Date `1967` and `1967-01-21`: asked, `1967-01-21` preselected, whichever photo has it; `1967` and `1968`: asked, kept photo's preselected.
  - `both`: the two texts, kept first, with an empty line between.
  - Two people with one name and different `personId` both stay; the same person by name only on one copy and with id on the other: one, with the id.
  - Uncertain date on one, the same date certain on the other: certain. Uncertain on both: uncertain. Chosen value uncertain where it came from: uncertain.
  - `aiMetadata` of a field survives only when the result has no value entered by the family for it; `autoSuggestions` is dropped.
  - Tags on one face: closer than half the width of the detected face, without a detected face closer than 4 percent. `aiSuggested` tags give way to confirmed ones without a question.
  - `match === null`: nobody is lost from `people`/`personIds`; `unplaced` lists the tags.
  - `needsRescan` of the result is the kept one's; the other goes to its `ScanRef`.
  - `mergedIds` = both photos' own plus `removed.id`; `separateFrom` = both photos' without the two ids; `uploadDate` the earlier; `fileName`, `id`, images the kept one's.
  - Joining the result with `removed` again changes nothing (a repeated join after a failure).
- [ ] **Step 2: Run** `npx playwright test tests/join-photos.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Compare people with `isSamePerson` (`utils/people.ts`), dates with `isPartialDate`. A repeated join is recognised by `kept.mergedIds` containing `removed.id`; then `joinPhotos` returns `kept` and `joinQuestions` is empty.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `Duplicates: the rules for joining two photos`.

### Task 6: Saving scans

**Files:** Create `services/scanStorage.ts`. Modify `services/storageService.ts`, `services/browserPhotoStorage.ts`, `utils/photoChanges.ts`, `firebase/firestore.rules`, `scripts/upload-archive-to-firebase.mjs`, `utils/historyTranslations.ts`, `components/HistoryList.tsx`. Test `tests/scan-storage.spec.mjs`, `firebase/rules.test.ts`, `functions/test/images.test.ts`, `functions/test/history.test.ts`.

**Interfaces — Consumes:** Task 5. **Produces:**
```ts
// StorageAdapter
/** Copies the pictures into the photo's own files and returns their stored addresses. Changes no record. */
storeScan(photoId: string, pictures: { originalUrl: string; restoredUrl?: string }): Promise<{ originalUrl: string; restoredUrl?: string }>;
/** An address the page can show, for a stored one. */
scanAddress(stored: string): Promise<string>;
saveResult(id, images, decide, resetIndexes?: boolean) // new last argument: search data is emptied in the same step

// storageService (written in services/scanStorage.ts, in the write queue like the rest)
joinPhotos(archive: string, kept: Photo, removed: Photo, match: ScanMatch | null, choices: JoinChoices, onKept: () => Promise<void>): Promise<Photo>;
addScan(archive: string, photo: Photo, picture: { dataUrl: string; fileName: string; brokenOff?: boolean }, match: ScanMatch | null): Promise<Photo>;
showScan(archive: string, photo: Photo, scanId: string, match: ScanMatch | null): Promise<Photo>;
separateScan(archive: string, photo: Photo, scanId: string, newId: string, match: ScanMatch | null): Promise<{ photo: Photo; separate: Photo }>;
deleteScan(archive: string, photo: Photo, scanId: string): Promise<Photo>;
export class PhotoChangedElsewhere extends Error {}
```

- [ ] **Step 1: Write the failing tests.** `tests/scan-storage.spec.mjs`, each for browser, folder and cloud (`tests/cloud-app.mjs`):
  - `joining keeps both scans and removes the other photo`: afterwards 1 photo; both pictures, read through `scanAddress`, have the bytes they had; the enhanced version is with its own scan.
  - `it can fail after every step`: make the picture copy, the kept record, `onKept` and the deletion fail in turn. Each time no picture is lost, both or one complete photo is there, and calling `joinPhotos` again ends in the same state as an undisturbed run.
  - `a photo changed elsewhere stops it`: change either stored record first: `PhotoChangedElsewhere`, nothing written.
  - `add, show, separate, delete`: after `addScan` the old scan and its enhanced version are in `otherScans`, face tags moved, search data gone, a new `originalRevision`; `showScan` back gives the tags their first positions (within 0.5 percent); `separateScan` makes a photo with the same details, its own files, and `separateFrom`; `deleteScan` removes the entry only.
  - `notes are joined in the cloud without entering the photo record`.
  - `firebase/rules.test.ts`: changing, adding or removing `otherScans` or `mergedIds`: owner only; `separateFrom`, `needsRescan`: editors; a file `original-scan-…`: only the owner replaces or deletes it.
  - `functions/test/images.test.ts`: files named only in `otherScans` are not unused, and `newImageLinks` renews their links.
  - `functions/test/history.test.ts`: joining gives one `changed` and one `deleted` entry; a renewed link in `otherScans` gives none.
- [ ] **Step 2: Run** `npx playwright test tests/scan-storage.spec.mjs`, and beside it `npm run test:rules`, then `npm run test:history-remote` (the emulators share their ports). Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** What is not obvious:
  - Order of joining: `refreshPhoto` both and compare with what was on screen (record without search data, by `sameValue`) → `storeScan` → `saveResult` on the kept photo, whose `decide` checks once more → notes → `onKept` (portraits) → `deletePhoto(removed.id)`.
  - Order of separating: `storeScan` into the new photo's files → save the new photo → take the entry out of the old one. A failure in between leaves the scan in both, never in none.
  - Without a `match`, joining drops the positions of the removed photo's tags; `addScan` and `showScan` keep the positions as they are.
  - `decide` gets the record with *stored* addresses. The shown scan becomes a `ScanRef` from those, never from the page's `blob:` addresses. In a folder, `saveImageFile` returns the old path for any address that is not data, so scans must not go through `savePhoto`.
  - Cloud files: `photos/<id>/original-scan-<uuid>` and `…-restored`. The Storage rules cover such names already.
  - In the cloud, notes are a record of their own and the rules refuse them inside a photo: save them with `adapter.savePhoto(next, false, false, base)`.
  - A changed `originalUrl` needs a new thumbnail, `originalRevision` and `resetIndexes`: a stored face index does not know which scan it belongs to.
  - The folder's `loadPhoto` keeps the images on screen; it must read them again when the stored `originalRevision` differs.
  - `otherScans` stays out of `LIST_FIELDS`: it is only ever changed inside `saveResult`.
  - Pictures of deleted scans are left to the nightly clean-up; in a folder the files stay, as with deleted photos.
  - The upload script copies the files of `otherScans` too and checks beforehand that they exist.
  - The history shows scans by file name.
- [ ] **Step 4: Run** the three commands again, and `tests/replace-original.spec.mjs tests/rotate.spec.mjs tests/ai-results-cloud.spec.mjs tests/archive-folder.spec.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `A photo can hold several scans`.

### Task 7: Joining and scans on screen

**Files:** Create `components/JoinPhotos.tsx`, `components/ScansSection.tsx`. Modify `components/DuplicatesDialog.tsx`, `components/lazyDialogs.tsx`, `components/PhotoEditor.tsx`, `App.tsx`, `utils/translations.ts` (the `replaceOriginal…` texts). Test `tests/join-photos-screen.spec.mjs`, `tests/replace-original.spec.mjs`.

**Interfaces — Consumes:** Tasks 3–6. **Produces:**
```ts
export const JoinPhotos: React.FC<{ pair: DuplicatePair; language: Language; directory: PeopleDirectory; onBack(): void; onJoin(keptId: string, choices: JoinChoices): Promise<void> }>;
export const ScansSection: React.FC<{ photo: Photo; canChange: boolean; language: Language; onShow(id: string): Promise<void>; onSeparate(id: string): Promise<void>; onDelete(id: string): Promise<void> }>;
/** utils/scanPlacement.ts: portraits cut from `fromId`; one that has no place loses its crop and shows the whole photo. */
export const movePortraits: (tree: FamilyTreeData, fromId: string, toId: string, move: (point: { x: number; y: number }) => { x: number; y: number } | null) => FamilyTreeData;
```

- [ ] **Step 1: Write the failing tests:**
  - `only what differs is asked`: equal copies: no question; different place: one question with both values.
  - `the larger scan is preselected, never one that needs rescanning`; choosing the other one swaps which address stays, and the face tags still sit on the faces.
  - `joining`: the text `Two photos become one. Both scans are kept.`, then the next pair; the gallery has one tile less.
  - `old links and portraits lead to the kept photo`: `?photo=<removed id>` opens it; a portrait cut from the removed photo shows the same face; a relative's waiting suggestion for the removed photo is listed at the kept one and can be confirmed.
  - `three copies are joined two at a time`.
  - `a failure is told and can be repeated`: after a failed deletion a message with *Try again*; after `PhotoChangedElsewhere` the text says the photo was changed elsewhere, and both are loaded again.
  - `scans in the editor`: no section with one scan; with two: file name and size, *Show this one*, *Make it a photo of its own*, *Delete this scan* (asks first; cancelling changes nothing). Editors see the pictures without the buttons, relatives nothing.
  - `Add a better scan`: change the first two tests of `replace-original.spec.mjs` to the new name and result: the old original and the enhanced version are in `otherScans`, the mark *Needs rescanning* is off unless the new scan breaks off; an unrelated picture asks `These two pictures could not be lined up` with *Keep the positions* and *Cancel*.
- [ ] **Step 2: Run** `npx playwright test tests/join-photos-screen.spec.mjs tests/replace-original.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** `changeImages` in `App.tsx` already guards a photo while its images change; joining guards both photos. App passes suggestions, `route.photo` and `avatarPhotoId` through `currentPhotoId`. Portraits move on joining, adding and showing a scan, as `handleRotatePhoto` does it. `storageService.replaceOriginal` goes once nothing uses it.
- [ ] **Step 4: Run** the same command and `tests/family-suggestions.spec.mjs tests/family-tree-avatar.spec.mjs tests/addresses.spec.mjs tests/roles-screens.spec.mjs`. Expected: PASS.
- [ ] **Step 5: Look at it** in the browser at desktop and phone size, both languages, both themes.
- [ ] **Step 6: Commit** `Duplicates: join photos and manage their scans`.

### Task 8: Whole check

**Files:** Create `DUPLICATES.md` (how it works and the measured numbers, like `PHOTO_SIMILARITY.md`). Modify what the checks show.

- [ ] **Step 1: Run side by side:** `npm run typecheck`, `npm run build`, `npm run test:csp`, `npm run test:rules`, `npm run test:history-remote`, `npm run mcp:test`, and the Playwright suite in 4 shards (`--shard=1/4` …). Expected: all pass. Emulator commands use the same ports, so those go one after another.
- [ ] **Step 2: Repeat Task 1, step 5** with the finished code, for the photos with an enhanced version from their originals. Expected: at least 36 of 38, at most 150 altogether.
- [ ] **Step 3: Go through "Done when"** in the spec and note the proof for each line in the pull request.
- [ ] **Step 4: Commit** `Duplicates: description and final checks`. Pushing, the pull request and the release wait for the owner. The new Firestore rules must be live before the app that needs them.
