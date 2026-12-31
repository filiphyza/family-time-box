# Downloads that carry their details (release b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A photo downloaded from the app holds what its file had on import and what the family added.

**Architecture:** `utils/downloadDetails.ts` decides what to write (pure, no bytes). `utils/writeMetadata.ts` puts it into a JPEG, PNG or WebP without touching the picture data. `DownloadLink` loads both on the first click and falls back to the picture as it is.

**Tech Stack:** TypeScript, Playwright. No new dependency; ExifTool only for checks on the owner's computer, and only if the owner agrees to installing it. Otherwise Pillow, which is there.

**Spec:** docs/superpowers/specs/2026-12-30-file-details-design.md, section 3

**Needs:** release (a): `readExif`, `readXmp`, `readFileMetadata`, `FileDetails`, `keywordParts`, `detailsOfShownScan`.

## Global Constraints

- The picture data stays the same, byte for byte. A stored picture is never changed by a download.
- A download never fails because of its details.
- Never written: internal notes, suggestions nobody confirmed, the path on disk.
- An unsure place or person gets "?" after it. For place, people, print size and estimated date only the app's present value counts.
- No family data in tests or commits. First download under 420,000 bytes.

## Review Focus

- A camera JPEG whose existing metadata is almost 64 kB: camera data stays, and the download still works. (Task 2)
- A maker's own block in the camera data, which breaks when it is moved: its offset does not change. (Task 2)
- A description with quotes, `&`, `<`, emoji or line breaks. (Task 2)
- An enhanced version that is cropped or turned, with a face outside of it. (Task 1)
- A slow line or a second click while the first download is being prepared: one file, and the button says that it is busy. (Task 3)

---

### Task 1: What goes into the file

**Files:** Create `utils/downloadDetails.ts`. Test: `tests/download-details.spec.mjs`.

**Interfaces:**
```ts
export interface DownloadDetails {
  title?: string; comment?: string; keywords: string[]; author?: string; subject?: string;
  taken?: string;            // 'YYYY:MM:DD HH:mm:ss', only for a complete date
  date?: string;             // YYYY, YYYY-MM or YYYY-MM-DD
  place?: string; people: string[]; camera?: FileDetails['camera']; gps?: FileDetails['gps'];
  faces: { name: string; x: number; y: number; width: number; height: number }[];  // middle and size, 0 to 1
  imported?: { title?: string; comment?: string; keywords?: string[] }; enhanced: boolean;
}
export const downloadDetails: (photo: Photo, directory: PersonDirectory, shown: 'original' | 'restored') => DownloadDetails;
```

- [ ] **Step 1: Failing tests.** Title is the first sentence of the description, else the file's; the comment has description, "Dátum: …" when the date is partial, "Na rube: …" and "Pôvodný komentár: …" or "Komentár (doplnil Claude): …", the last only when it says something else; keywords in the order and form of the spec; a place in the file that the family corrected and a person they removed are absent from the keywords but present in `imported`; suggested values are absent everywhere; "1989-03" gives `date` and no `taken`; the camera's time is used only when the day is the same, otherwise 00:00:00; people are written without years; notes and path appear nowhere in the JSON of the result; faces on a cropped and on a turned enhanced version are at the right place within 0.5 %, and one outside of it is left out while the name stays; a tag without a detected face gets a box of 8 % of the shorter side.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with `shownFaceTags` and the corners of the detected box through `intoFrame`.
- [ ] **Step 4:** Run. Expected: pass. **Step 5:** Commit "Work out the details of a download".

### Task 2: Writing them

**Files:** Create `utils/writeMetadata.ts`, `utils/writeExif.ts`, `utils/writeXmp.ts`. Test: `tests/write-metadata.spec.mjs`.

**Interfaces:**
```ts
export const writeMetadata: (picture: Uint8Array, details: DownloadDetails) => Uint8Array | null;  // null: format or file it cannot write to
export const appendExif: (block: ExifBlock | null, details: DownloadDetails, limit: number) => Uint8Array | null;
export const mergeXmp: (packet: string | null, details: DownloadDetails) => string;
```
How EXIF is written: the old block stays where it is, a new main directory (and a new Exif directory when "Date taken" changes) is added at its end and the header points there, so no old offset moves. Limit for JPEG: 65,533 bytes with the header. When it does not fit, the comment is shortened with "…"; when it still does not, the block stays as it was and only XMP is written.
XMP: `dc:title`, `dc:description`, `dc:subject`, `dc:creator`, `photoshop:DateCreated`, `Iptc4xmpExt:PersonInImage`, `Iptc4xmpCore:Location`, `mwg-rs:Regions`; when enhanced, `Iptc4xmpExt:DigitalSourceType` = `http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia`; the imported texts as `ftb:ImportedTitle`, `ftb:ImportedComment`, `ftb:ImportedKeywords` in the namespace `urn:family-time-box:1.0:` (only a name). Other properties of an existing packet stay.

- [ ] **Step 1: Failing tests.** Read back with `readFileMetadata`: Slovak letters, `&<>"`, emoji and line breaks; everything after the last metadata segment is the same as before; existing camera, GPS and an invented maker block are byte-identical and at the same offset; a second download of a downloaded file does not double anything; PNG checksums and WebP sizes are right, and the browser opens all three; 64 kB of old EXIF; a cut-off JPEG and a GIF give `null`; a downloaded file uploaded again gives the same place, people, size, unsure date and original scan.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run. Expected: pass.
- [ ] **Step 5:** Commit "Write details into JPEG, PNG and WebP".

### Task 3: The download button

**Files:** Modify `components/DownloadLink.tsx`, `components/PhotoEditor.tsx`, `utils/translations.ts`. Test: extended `tests/download-name.spec.mjs`.

**Interfaces:** `DownloadLink` gets `details?: () => Promise<DownloadDetails>` and `onWithoutDetails?: () => void`. Document pages and the failed-enhancement link pass neither and stay as they are.

- [ ] **Step 1: Failing tests.** Original and enhanced versions each hold their own details; the newest text counts, also one still being typed; a format without support, a writer that cannot load and a writer that throws all save the untouched picture and show "Saved without its details." / "Uložené bez údajov."; a second click while busy does nothing and the button has `aria-busy`; the file name is as before.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement; the writer loads with `loadOnDemand`. **Step 4:** Run with the content-security-policy test. Expected: pass.
- [ ] **Step 5:** Commit "Downloaded photos carry their details".

### Task 4: Rotating keeps camera data

**Files:** Modify `services/imagePrep.ts` (`rotateImage`), `utils/writeExif.ts`. Test: extended `tests/rotate.spec.mjs`.

**Interfaces:** `carryMetadata(from: Uint8Array, to: Uint8Array, size: { width: number; height: number }): Uint8Array`: orientation 1, new pixel size, no embedded preview, no old face areas; on any problem it returns `to`.

- [ ] **Step 1: Failing tests.** A camera JPEG with orientation 6, turned once, shows upright, has orientation 1, camera, time and GPS; a picture without metadata turns as before; damaged metadata does not stop the turn.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run. Expected: pass. **Step 5:** Commit "Rotating keeps the camera data".

### Task 5: Check outside the app, and finish

- [ ] **Step 1:** Download 12 invented and, on the owner's computer only, 10 real photos through the app's own code into the scratch folder: read them with a second program and with Windows' properties. Expected: title, comment, keywords and complete dates as in the app; decoded pixels identical.
- [ ] **Step 2:** Add downloads to `FILE_DETAILS.md`. Typecheck, all browser tests in two halves, then the built-site tests alone. Expected: pass, first download below 420,000 bytes.
- [ ] **Step 3:** Whole-branch review and fixes. Send the owner one downloaded photo to open in Windows. Then stop for their yes to upload and to release.
