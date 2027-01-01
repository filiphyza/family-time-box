# File details

The file of a scan says more than its date: a title, a comment, a place, names, a print size. The app keeps this at upload in a section of its own, **File details** ("Údaje zo súboru"), and offers what it can use. Why it is built this way is in `docs/superpowers/specs/2026-12-30-file-details-design.md`.

**What is kept**, for each scan of a photo (`FileDetails` in `types.ts`):

| Field | Where it comes from |
|---|---|
| File name | the name at upload |
| Path on disk | typed by hand, given through the connector, or filled by the move below. A browser does not tell it |
| Earlier scan number | the keyword "pôvodný sken: …" or "original scan: …", or typed, also through the connector |
| Print size | the keyword "Formát: …" or "Print size: …", otherwise pixels and resolution from 150 dpi ("about 9 × 13 cm"), or typed, also through the connector |
| Title, comment, subject, keywords, author | the Windows tags, XMP, IPTC and EXIF of the file |
| Taken, camera, GPS position | EXIF, only when it names a camera maker: a scanner's date is not the photo's |
| Title and comment added by Claude | the file's software tag says "metadata by Claude" |
| Text on the back | typed, given through the connector, or filled by the move |

TIFF, JPEG, PNG and WebP are read (`utils/fileMetadata.ts`), a TIFF before it is converted. The file's own texts stay as they were. A text is kept up to 8,000 letters. Path, earlier scan number, print size and text on the back can be changed.

**Who sees them:** editors and the owner, like the internal notes. A relative's page does not ask for them and does not show the section. In the cloud each photo has a record of its own, `photoFiles/<photo id>`, apart from the notes, so that a page which replaces the notes record cannot erase them. Changes are in the change history. In folder and browser storage they are part of the photo.

## In the photo editor

**The section** is below the internal notes and closed at first. It is about the scan that is shown. Empty texts from the file are left out, and so is a comment that only repeats the title; the four fields that can be changed are always there. While the shown scan has no text on the back but another scan of the photo has one, that is shown, too, as **Text on the back (another scan)**; it can be changed while its scan is shown. Names in the file that are not on the photo are listed with **Add to photo**. A name with a "?" is added without it and marked unconfirmed.

**At upload** the file fills in the photo, with suggestions set to manual or automatic. The keywords may be Slovak, as here, or English (the table is under Downloads):

| In the file | On the photo |
|---|---|
| a date in the comment | the date. It is marked unsure when the words around it say so ("cca", "asi", "?") or a keyword says "dátum odhadnutý" |
| a title that is only a date, when the comment has none | the date, marked unsure |
| a camera's date, when neither gives one | a suggested date |
| "Miesto: …" | a suggested place, unsure with a "?"; none when two places differ |
| a title, otherwise the comment without its date | a suggested description |
| exactly one "Osoba: …" who is exactly one person in the tree, and exactly one face found | a suggested name for that face, once the faces are known; unconfirmed with a "?" |

Texts that scanners and cameras write on their own are not used. A comment from the plain EXIF description field, where scanners write too, gives a date only when it is nothing but the date. Suggestions say **From the file**, are confirmed or dismissed like the others and count in Review. A scan added to a photo that exists keeps its details but suggests nothing and changes no date.

**Saving.** A field is saved when you leave it; Escape brings back what was there. Only what changed is written. A change to the details needs a connection: without one the page says that the photo was not saved, keeps the text and saves it with a later change. Do not close the page before that. The rest of the same edit is kept as usual.

**A text that could not be saved**, because the picture was changed meanwhile (turned on another device, for example), is listed above the section. **Use here** puts it on the scan that is shown now; when that field says something else, the button is **Replace** and both texts are shown, and text on the back is added below what is there. **Discard** drops it. The list lasts as long as the page is open; closing it, signing out or opening another archive asks first.

**Search** finds the texts of all scans of a photo for those who see them: file name, path, earlier scan number, print size, text on the back, title, comment, subject, keywords, author and camera. Not the time taken or the GPS position.

**When the details cannot be read** (the access rules do not know them yet, or there is no connection and no copy), the photos load without them and the section says so. A photo uploaded then is saved without its details, and they are not read later.

## Through the connector

Claude reads and changes the same details ([mcp/README.md](mcp/README.md)); a relative's Claude gets none of them.

- **`get_photo`** gives the details of each scan of a photo, and **`search_photos`** finds their texts.
- **`update_file_details`** sets path, earlier scan number, print size and text on the back of the scan that is shown. It saves at once, so Claude uses it only when the user asked for it. The file's own texts cannot be changed.
- **`upload_photos`** (local connector only) reads a file as the app does and keeps its path. The suggestions from the file are made by the upload itself.
- File data does not go into the notes any more. Claude's notes are for conclusions and reasons (`add_photo_notes`, `edit_photo_note`).

## Downloads

**Download** in the photo editor saves the version that is shown, the original or the enhanced one, in full size and with its details. They are written into the saved copy only; the stored picture stays as it is (`utils/downloadDetails.ts` decides what, `utils/writeMetadata.ts` writes it). Pages of documents are saved without details.

| In the saved file | From |
|---|---|
| Title | the first sentence of the description, otherwise the file's title |
| Comment | the description, and below it the date ("unknown" when none is confirmed), the text on the back and the file's own comment when it says something else, each after its label |
| Keywords | place, each person, series, tags, print size, earlier scan, whether the date is a guess, the app's number of the photo, and the file's other keywords |
| Date taken | only a complete date, with the camera's time when the day is the same. "1989" or "1989-03" is in the comment and the XMP date |
| Author, subject | File details, otherwise the stored picture |
| Camera, GPS position | the stored picture, otherwise File details |
| People and face areas | the names on the photo, placed for the version that is saved; a face outside a cropped version is left out |
| Title, comment and keywords as imported | unchanged, in a part of the XMP that only this app uses |

**The labels** are in the language selected in the app when Download is pressed, and so is the date after "Date:". What the family wrote is never translated.

| | Slovak | English |
|---|---|---|
| Keywords | `Miesto: …` | `Place: …` |
| | `Osoba: …` | `Person: …` |
| | `Séria: …` | `Series: …` |
| | `Formát: 9x13 cm`, calculated: `Formát: 9x13 cm (podľa skenu)` | `Print size: 9x13 cm`, calculated: `Print size: 9x13 cm (from the scan)` |
| | `pôvodný sken: …` | `original scan: …` |
| | `dátum odhadnutý` | `date estimated` |
| | `Family Time Box foto: …` | `Family Time Box photo: …` |
| Comment | `Dátum: 15. júla 1989`, `Dátum: neznámy` | `Date: July 15, 1989`, `Date: unknown` |
| | `Na rube: …` | `On the back: …` |
| | `Pôvodný komentár: …` | `Original comment: …` |
| | `Komentár (doplnil Claude): …` | `Comment (added by Claude): …` |

An upload understands both languages, whatever the app's language is, also mixed in one file. A photo downloaded in one language, uploaded and downloaded in the other has only the labels of the second. The table in the code is `LABELS` in `utils/fileDetails.ts`.

An unsure place or person has a "?" after it. An enhanced picture is marked as edited with AI. The Slovak words are the ones the scans use, and an upload understands a downloaded photo as it does a scan: it takes the date, suggests the place and lists the people. As the description it suggests only the first sentence; the whole text stays under File details. It does not put the photo into its series. "Dátum: neznámy" or "Date: unknown" means no date, so a year in the other texts is not taken for one.

**Left out:** the internal notes, suggestions nobody confirmed and the path on disk. A place that was corrected or a person who was removed is not in the keywords any more, only in the part with the imported texts.

**A relative's download** has nothing from File details, which relatives cannot see: no text on the back, for example. Where the photo has no texts of its own, the title and comment in the stored picture stay as they are, with labels in the language they were written in, and so do its plain keywords.

**Formats:** JPEG, PNG and WebP. Only the details are added, the picture data stays the same byte for byte. In a JPEG they have to fit into 64 kB: very long texts are cut there and end with "…".

**When they cannot be written** (another format, a damaged file, or the script for it does not load within 10 seconds), the picture is saved as it is and the page says **Saved without its details**. It says so, too, when the file details could not be read; then the file has only what the photo itself says.

**What Windows shows** under Properties, Details:

| | JPEG, WebP | PNG |
|---|---|---|
| Title, tags, authors | yes | yes |
| Comments, date taken, subject, camera | yes | no, although they are in the file |

Without a subject Windows shows the title there. A tag with a comma is shown whole and once more in parts; the file has it once.

## Turned, joined, separated and deleted scans

The details belong to a scan, not to the photo (`utils/movedDetails.ts`, `services/scanStorage.ts`).

- **Turned:** they go to the turned scan. The new picture keeps the camera data of the old one, such as camera, time, GPS position and resolution; so do enhanced versions and pages of documents. Previews and face areas inside the file are dropped, as they would show the old position, and so is the colour profile, as the turned picture is sRGB. When the script for this cannot be loaded, the turn fails and nothing changes.
- **Added or shown:** each scan keeps its own.
- **Joined:** the details of the other photo's scans go to the kept photo before that photo is deleted.
- **Separated:** they go to the scan's own photo.
- **Scan deleted:** its details are deleted. What describes the print, not the file, goes to the shown scan first: a text on the back into the empty field, or on a line of its own below another text, and a print size that was typed or came from a keyword, unless the shown scan has one. A size that was only calculated gives way to it. Path, earlier scan number and the texts of the file go with the scan. The question before deleting says this when the scan has such details. To delete the shown scan, show another one first.
- **Photo deleted:** all of its details are deleted, the text on the back as well.

When the two sides say different things about one scan and it cannot be told which is newer, the kept or target entry stays as it is (when only the mark "added by Claude" is in doubt, the text is shown without it) and the other one is saved beside it as `<scan>~<photo>`, the photo it came from. Nobody sees such a second entry in the app and search does not look at it, but it goes wherever its scan goes, and the change history has it. While copying, both photos also hold `…~base` entries: what was copied, so that a second try knows who changed what. They are removed when the work is done.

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
- **`--restore`** puts back what the moves changed, except where something changed since or the move is not in place any more. It says once per photo what became of it. Take the newest backup: it holds the moves of all runs of this project. A damaged earlier backup stops `--apply` before anything is written, and is named.

It never changes a scan file, makes no suggestion, changes no date, place or person, replaces no detail that is stored already, and removes no line that it does not recognise. When the notes say both that the family wrote a comment (also in a line "Text na rube / pôvodný komentár") and that Claude did, both lines stay and nothing is marked. It skips a photo when it is not certain which file or scan is meant, when somebody edited its details by hand, or when a line would be lost.

**Check against Windows.** `scripts/check-file-details.mjs` compares title, comment, keywords, author and subject as the app reads them with what Windows shows. It runs on Windows, only reads the scans, prints numbers and ends with PASS or NOT PASS. The texts go to `--out`, outside any repository.

```powershell
node scripts/check-file-details.mjs --folder E:\Scans --out E:\reports\check
```

`--folder` holds a folder for each year. `--sample` sets how many files (300), `--others` takes the folders not named with a year, and `--part 1/6` runs one of six parts.

## Releasing it

In this order:

1. **Access rules.** Without them the app cannot read or save file details, and what an upload reads is lost. The change history does not open for editors either: the app asks for the entries about file details, and the old rules refuse the whole list.
   ```powershell
   npx firebase-tools deploy --only firestore:rules --project <projectId>
   ```
2. **Functions.** They record the history of `photoFiles` from the first change, and the photo analysis leaves faces alone while the name in a file waits for the app. They need `functions/.env` with the region of the live functions (see `functions/README.md`); git ignores that file, so a new worktree does not have it, and without it the functions would be set up a second time in the United States. The first time, publish `historyOfPhotoFiles` by itself with `--force`, which a new function that retries needs. Name them, because `--only functions` would also publish the hosted connector:
   ```powershell
   npx firebase-tools deploy --project <projectId> --only "functions:analysis:analyzeNewPhoto,functions:analysis:analyzeArchive,functions:analysis:checkHistory,functions:analysis:historyOfPhotos,functions:analysis:historyOfDocuments,functions:analysis:historyOfPhotoNotes,functions:analysis:historyOfDocumentNotes,functions:analysis:historyOfPhotoFiles,functions:analysis:historyOfArchive,functions:analysis:historyOfMembers,functions:analysis:historyOfSuggestions"
   ```
   After a change of the labels, `analyzeNewPhoto` and `analyzeArchive` have to be published before the app: they read the same keywords, and would not know the name in a file whose labels are new to them.
3. **App.** Merging to `main` publishes it. Then the app has to be reloaded on every device, the phones and tablets of the editors as well as your own: a page from before does not take the details along when it turns or joins a scan, and leaves the text on the back behind when it deletes one. Rebuild a local connector with `npm run mcp:build`.
4. **The move**, last: only the new app shows what leaves the notes. A connector before version 2.6.0 does not see the lines that were moved, so the move is best made after that one is published and installed. It adds about two entries per photo to the change history, one for the notes and one for the file details.

The hosted connector is published on its own, after the app (`mcp/README.md`). One from before version 2.6.0 can replace a suggestion from a file with its own, and name a face before the name in the file was used.

Tests: `file-metadata`, `file-details`, `file-upload-details`, `file-details-storage`, `file-details-section`, `file-details-move`, `scan-storage`, `download-details`, `write-metadata`, `download-name` and `rotate` in `tests/`, `firebase/rules.test.ts` for the roles and `functions/test/` for the history.
