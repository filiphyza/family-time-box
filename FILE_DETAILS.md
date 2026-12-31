# File details

The file of a scan says more than its date: a title, a comment, a place, names, a print size. The app keeps this at upload in a section of its own, **File details** ("Údaje zo súboru"), and offers what it can use. Why it is built this way is in `docs/superpowers/specs/2026-12-30-file-details-design.md`.

**What is kept**, for each scan of a photo (`FileDetails` in `types.ts`):

| Field | Where it comes from |
|---|---|
| File name | the name at upload |
| Path on disk | typed by hand, or filled by the move below. A browser does not tell it |
| Original scan | the keyword "pôvodný sken: …", or typed |
| Print size | the keyword "Formát: …", otherwise pixels and resolution from 150 dpi ("about 9 × 13 cm"), or typed |
| Title, comment, subject, keywords, author | the Windows tags, XMP, IPTC and EXIF of the file |
| Taken, camera, GPS position | EXIF, only when it names a camera maker: a scanner's date is not the photo's |
| Title and comment added by Claude | the file's software tag says "metadata by Claude" |
| Text on the back | typed, or filled by the move |

TIFF, JPEG, PNG and WebP are read (`utils/fileMetadata.ts`), a TIFF before it is converted. The file's own texts stay as they were. Path, original scan, print size and text on the back can be changed.

**Who sees them:** editors and the owner, like the internal notes. A relative's page does not ask for them and does not show the section. In the cloud each photo has a record of its own, `photoFiles/<photo id>`, apart from the notes, so that a page which replaces the notes record cannot erase them. Changes are in the change history. In folder and browser storage they are part of the photo.

## In the photo editor

**The section** is below the internal notes and closed at first. It is about the scan that is shown. Empty texts from the file are left out, and so is a comment that only repeats the title; the four fields that can be changed are always there. Names in the file that are not on the photo are listed with **Add to photo**.

**At upload** the file fills in the photo, with suggestions set to manual or automatic:

| In the file | On the photo |
|---|---|
| a date in the comment | the date. It is marked unsure when the words around it say so ("cca", "asi", "?") or a keyword says "dátum odhadnutý" |
| a title that is only a date, when the comment has none | the date, marked unsure |
| a camera's date, when neither gives one | a suggested date |
| "Miesto: …" | a suggested place, unsure with a "?"; none when two places differ |
| a title, otherwise the comment without its date | a suggested description |
| exactly one "Osoba: …" who is exactly one person in the tree, and exactly one face found | a suggested name for that face, once the faces are known |

Texts that scanners and cameras write on their own are not used. A comment from the plain EXIF description field, where scanners write too, gives a date only when it is nothing but the date. Suggestions say **From the file**, are confirmed or dismissed like the others and count in Review. A scan added to a photo that exists keeps its details but suggests nothing and changes no date.

**Saving.** A field is saved when you leave it; Escape brings back what was there. Only what changed is written. A change to the details needs a connection: without one the page says that the photo was not saved, keeps the text and saves it with a later change. Do not close the page before that. The rest of the same edit is kept as usual.

**A text that could not be saved**, because the picture was changed meanwhile (turned on another device, for example), is listed above the section. **Use here** puts it on the scan that is shown now; when that field says something else, the button is **Replace** and both texts are shown, and text on the back is added below what is there. **Discard** drops it. The list lasts as long as the page is open; closing it, signing out or opening another archive asks first.

**Search** finds the texts of all scans of a photo for those who see them: file name, path, original scan, print size, text on the back, title, comment, subject, keywords, author and camera. Not the time taken or the GPS position.

**When the details cannot be read** (the access rules do not know them yet, or there is no connection and no copy), the photos load without them and the section says so. A photo uploaded then is saved without its details, and they are not read later.

## Turned, joined, separated and deleted scans

The details belong to a scan, not to the photo (`utils/movedDetails.ts`, `services/scanStorage.ts`).

- **Turned:** they go to the turned scan.
- **Added or shown:** each scan keeps its own.
- **Joined:** the details of the other photo's scans go to the kept photo before that photo is deleted.
- **Separated:** they go to the scan's own photo.
- **Scan or photo deleted:** they are deleted.

When the two sides say different things about one scan and it cannot be told which is newer, the kept or target entry stays as it is and the other one is saved beside it as `<scan>~<photo>`, the photo it came from. Nobody sees such a second entry in the app and search does not look at it, but it goes wherever its scan goes, and the change history has it. While copying, both photos also hold `…~base` entries: what was copied, so that a second try knows who changed what. They are removed when the work is done.

## The move out of the notes

Before this release file data was written into the internal notes. `scripts/move-file-details.mjs` moves it, once. It finds each photo's file through the path in its notes, reads the details from the file itself, and takes out of the notes only what the details then hold, or what says nothing ("neuvedené"). It looks only at blocks that start with "Metadáta zo súboru (doplnil Claude", "Kontext z archívu (doplnil Claude" or "Nové umiestnenie súboru". Run it from the app folder, with a service-account key and a report that are outside every repository.

```powershell
# Report: only reads. --folder is where the paths in the notes start.
node scripts/move-file-details.mjs --key E:\keys\key.json --folder E:\Scans --report E:\reports\move.json
# Write what the report says, for the first 20 photos only, and then for the rest.
node scripts/move-file-details.mjs --key E:\keys\key.json --report E:\reports\move.json --apply --first 20
node scripts/move-file-details.mjs --key E:\keys\key.json --report E:\reports\move.json --apply
# Put it back.
node scripts/move-file-details.mjs --key E:\keys\key.json --restore E:\keys\file-details-backup-<project>-<time>.json
```

- **Report:** the whole plan, and beside it a `.txt` with totals, 20 photos before and after, titles to judge and every line that stays. Read it before `--apply`. `--part 1/6` does one part of a long run, and `--new` reads the archive again.
- **`--family-titles`** (with the report): where the file's title is also a paragraph of the notes, title and comment are not marked as added by Claude.
- **`--apply`** first saves all notes and file details next to the key. It leaves a photo alone when its notes or details changed since the report. It can be stopped and run again.
- **`--restore`** puts back what the moves changed, except where something changed since. Take the newest backup: it holds the moves of all runs.

It never changes a scan file, makes no suggestion, changes no date, place or person, replaces no detail that is stored already, and removes no line that it does not recognise. It skips a photo when it is not certain which file or scan is meant, when somebody edited its details by hand, or when a line would be lost.

**Check against Windows.** `scripts/check-file-details.mjs` compares title, comment, keywords, author and subject as the app reads them with what Windows shows. It runs on Windows, only reads the scans, prints numbers and ends with PASS or NOT PASS. The texts go to `--out`, outside any repository.

```powershell
node scripts/check-file-details.mjs --folder E:\Scans --out E:\reports\check
```

`--folder` holds a folder for each year. `--sample` sets how many files (300), `--others` takes the folders not named with a year, and `--part 1/6` runs one of six parts.

## Releasing it

In this order:

1. **Access rules.** Without them the app cannot read or save file details, and what an upload reads is lost.
   ```powershell
   npx firebase-tools deploy --only firestore:rules --project <projectId>
   ```
2. **Functions.** They record the history of `photoFiles` from the first change, and the photo analysis leaves faces alone while the name in a file waits for the app. Name them, because `--only functions` would also publish the hosted connector:
   ```powershell
   npx firebase-tools deploy --project <projectId> --only "functions:analysis:analyzeNewPhoto,functions:analysis:analyzeArchive,functions:analysis:checkHistory,functions:analysis:historyOfPhotos,functions:analysis:historyOfDocuments,functions:analysis:historyOfPhotoNotes,functions:analysis:historyOfDocumentNotes,functions:analysis:historyOfPhotoFiles,functions:analysis:historyOfArchive,functions:analysis:historyOfMembers,functions:analysis:historyOfSuggestions"
   ```
3. **App.** Merging to `main` publishes it. Then reload the app on every own device: a page from before does not take the details along when it turns or joins a scan. Rebuild a local connector with `npm run mcp:build`.
4. **The move**, last: only the new app shows what leaves the notes.

The hosted connector is published only with the later connector release. Until then it can replace a suggestion from a file with its own, and name a face before the name in the file was used.

Tests: `file-metadata`, `file-details`, `file-upload-details`, `file-details-storage`, `file-details-section`, `file-details-move` and `scan-storage` in `tests/`, `firebase/rules.test.ts` for the roles and `functions/test/` for the history.
