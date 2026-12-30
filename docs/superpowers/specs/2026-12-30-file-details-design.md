# File details, downloads that carry their details, and the connector

**Why:** the scans already say a lot (title, comment, place, names, print size), but the app reads only a date from them. Claude's scan agent has therefore written file details into the internal notes of nearly every photo, where they bury what people wrote. And a photo that leaves the app loses everything the family entered. This is part 3 of 3 of the owner's "recognition handover"; parts 1 (duplicates) and 2 (series suggestions) are live.

**Decided by the owner:** file details get a section of their own. A downloaded full-size photo holds its details: what it had on import, and what the app added. The connector can manage photo series. The rest below are the builder's calls, for the owner to check.

**Goals**
1. Nothing that a file says is lost at upload, and it is offered where it helps.
2. The internal notes hold what people and Claude concluded, not file data.
3. A downloaded photo explains itself in Windows and in photo programs, without the app.
4. Claude can do through the connector what it now works around in notes.

**Not goals:** using scan numbers as evidence; reading date stamps from the picture; looking up places from GPS (it would send them to an outside service); downloading many photos at once; details in downloaded document pages; changing the scans on the owner's disk; brightening 16-bit scans (two real ones were tried and come out right).

**Must not happen:** a guess stored as a fact; text written by a person removed from the notes; a download that fails because its details could not be written; internal notes leaving the archive in a picture.

## What was measured (December 30, 2026, reading only)

- Of 500 of the 2,043 scans: 94 % have a comment and keywords, 93 % a title. Most were written by the scan agent, not by the family. 47 % carry the keyword "dátum odhadnutý" (date estimated). Common keywords: "Miesto: …", "Osoba: …", "Formát: 9x13 cm", "pôvodný sken: …", "Family Time Box foto: <id>".
- 1,812 of 1,818 photos have notes. 1,809 of them name the file on disk, and 1,808 of those files are there.
- Windows shows title, comment, keywords and date from a JPEG with both EXIF and XMP, with Slovak letters intact. XMP alone shows no comment or date there.

## 1. File details in the app

**What is kept** for each scan of a photo:

| Field | From |
|---|---|
| File name and path | the name at upload; the path only through the connector or the move below, as a browser does not reveal it |
| Original scan | keyword "pôvodný sken" |
| Print size | keyword "Formát", otherwise pixels and resolution, when the resolution is 150 dpi or more; shown as "about 9 × 13 cm" when calculated |
| Title, comment, subject, keywords, author | the Windows tags of a TIFF or JPEG, and XMP and IPTC in a JPEG |
| Taken (with time), camera, GPS | EXIF, only when a camera maker is given (a scanner's date is not the photo's). GPS is only kept and written back |
| Added by Claude | whether the title and comment were written by the scan agent (the file's software tag says "metadata by Claude"), other than a comment the notes quote as the family's |
| Text on the back | entered by hand or through the connector |

The file's own texts are kept as they were, all keywords included, and cannot be edited. Path, original scan, print size and text on the back can.

**Who sees them:** editors and the owner, like the internal notes, because much of it comes from there. They get a record of their own per photo (`photoFiles`), readable and writable like `photoNotes`, and are in the change history. That needs one line in the access rules and one more history function, both published before release (a). They cannot sit in the notes record: a page still open on the old version and the hosted connector replace that whole record when they save notes, and would erase them. A joined photo shows the details of the scan that is shown.

**Where:** a closed section "File details" (Slovak "Údaje zo súboru") below the internal notes in the photo editor. Empty fields are left out. Search finds these texts for editors, as it finds notes.

```
▾ File details
  File            Family Archive\1975\1975_na-lyziach_img100.tif
  Original scan   img100
  Print size      9 × 13 cm
  Comment         Na lyžiach 1975
  Back            –
```

**At upload** the file fills in the photo, whether suggestions are set to manual or automatic:

| In the file | On the photo |
|---|---|
| date in the comment | the date, as now; new: with "cca", "ca", "okolo", "~", "asi" or "?" beside it, or the keyword "dátum odhadnutý", it is marked as unsure |
| date taken by a camera, when the comment has none | a suggested date (camera clocks are often wrong) |
| "Miesto: …" | a suggested place |
| title, otherwise the comment without its date | a suggested description |
| exactly one "Osoba: …", who is exactly one person in the tree, and exactly one face is found | a suggested name for that face |
| any other name | listed in File details with "Add to photo" |

Suggestions say "From the file". They are confirmed or dismissed like the others and count in Review.

## 2. Moving the details out of the notes (once)

A script on the owner's computer reads each photo's file on disk, through the path in its notes, and fills the file details from the file itself. It then takes out of the notes only what is file data:

- blocks that start with "Metadáta zo súboru (doplnil Claude" and "Nové umiestnenie súboru", when every line in them is a known file field;
- from such a block with other lines, only the lines whose whole value is in the file details or says nothing ("neuvedené"); a date with a reason, for example, stays under its heading;
- single lines "Súbor na disku", "Formát", "Kľúčové slová", "Komentár zo súboru" inside "Kontext z archívu" blocks.

Everything else stays word for word: conclusions, open questions, descriptions, "Hodnotenie z revízie", and any line the script does not recognise. Text about the back moves to "Text on the back". Where the notes say that Claude wrote the comment, the details say so, too ("added by Claude"). The move makes no suggestions and changes no date, place or person.

**Safety:** it first only reports. The owner sees the totals and 20 photos before and after, and says yes. Before each write, the old notes go to a backup file on the owner's computer; the script can put them all back. A photo whose notes changed meanwhile is skipped and reported. It can be run again.

## 3. Downloads

"Download" in the photo editor saves the shown version, original or enhanced, in full size with its details. The stored picture is not changed; the details are written while saving.

| In the file | From |
|---|---|
| what the stored picture already has, such as camera data | kept |
| what the file had on import and the picture lost | written back from File details: author, subject, camera, time and GPS. TIFFs become JPEGs at upload, and enhanced versions are new files |
| the file's title, comment and keywords as imported | complete and unchanged in a part of the XMP of their own, so nothing of the import is lost where the app now says something else |
| Title | the first sentence of the description, otherwise the file's title |
| Comment | the description; under it "Pôvodný komentár: …" with the file's comment, if it says something else, or "Komentár (doplnil Claude): …" |
| Keywords | "Miesto: …", "Osoba: …" for each person, "Séria: …", tags, "Formát: …", "pôvodný sken: …", "dátum odhadnutý" when unsure, "Family Time Box foto: <id>", and the file's other keywords. For place, people, print size and estimated date only the app's present value counts, so a corrected place or a removed person does not come back |
| Date taken | only a complete date (day, month, year); the app's date wins, with the camera's time when the day is the same; any date, also "1989" or "1989-03", goes in the XMP date and the comment |
| Text on the back | in the comment, "Na rube: …" |
| People and faces | names, and the face areas in the form photo programs read (MWG regions), placed for the version that is saved |

- The keywords are the ones the scans already use, so a downloaded photo that is uploaded again is understood.
- Rotating a picture in the app keeps its camera data from now on.
- Left out: internal notes, suggestions nobody confirmed, the path on disk. An unsure place or person gets "?" after it.
- An enhanced picture is marked as edited with AI.
- JPEG, PNG and WebP. For other formats, or when writing fails, the picture is saved as it is, and a message says that it has no details.

## 4. Connector

Same tools in the local and the hosted connector, unless stated. Everything is written like the present direct edits: only the fields concerned, only when nothing changed meanwhile, with a backup before.

| Tool | What it does |
|---|---|
| `get_photo`, `search_photos` | also give series, needs rescanning, file details and other scans; search can filter by series and needs rescanning |
| `list_series` | name, dates, number of photos, cover |
| `create_series` | a name and at least one photo |
| `update_series` | rename, set the cover, add and remove photos |
| `dissolve_series` | the photos stay, the series goes |
| `suggest_photo_details` | also takes up to 50 photos at once; the answer says for each whether it was suggested or why not |
| `set_needs_rescan` | sets or clears the mark, up to 50 photos |
| `update_file_details` | path, original scan, print size, text on the back |
| `edit_photo_note` | replaces or removes one paragraph that Claude wrote |
| `upload_photos` | also fills the file details and suggestions as the app does; new `rescanOf`: this file is a better scan of that photo (local only, as now) |

- **Series are saved at once**, without a review step, and Claude is told to do it only when the user asked for that change. A photo that is in another series is refused unless `move: true`. Taking a photo out declines that series for it, as in the app. All of it is in the change history.
- **Better scans** (`rescanOf`): the file is uploaded as a photo of its own and the pair stands first in Duplicates, "Added as a better scan", even when the check itself would not find it. The owner compares and joins them there, and the app carries the faces over. When the two pictures cannot be lined up, they can still be joined; the app first lists the faces it cannot place, as it does today for faces outside the chosen scan. A connector that swapped pictures by itself could not place the faces, and nobody would have looked.
- **Claude's own notes:** a paragraph counts as Claude's when its first line names Claude in brackets with a date, as nearly all present ones do. `add_photo_notes` writes that line itself from now on. All other paragraphs are refused.
- After release the scan agent's instructions should say: file data goes to `update_file_details`, not to notes. They are outside this repository; the owner gets the text.

## 5. Moving document pages

In the document editor, "Move to another document…" on a page: choose a document, and the page goes to its end with its enhanced version and preview. The last page of a document cannot be moved. Only the owner, as for removing pages. The page is added to the other document first and then removed here, so that a broken connection leaves it twice, never nowhere.

## Approaches

- **Where file details live:** *a record of their own beside the notes* (**chosen**; private like the notes, and no older page can erase them); a field in the notes record (no rule change, but older pages and the present hosted connector would erase it); on the photo record (every relative would load and see them); left in the notes (the owner decided against it).
- **When downloads get their details:** *while saving, in the browser* (**chosen**; always up to date, the stored original stays as it was); written into the stored pictures on every change (rewrites originals, slow, and a mistake would damage them).
- **Series through the connector:** *saved at once when the user asks* (**chosen**; "manage", as for documents); as suggestions (the app already suggests series itself).

## Order and checks

Three releases, each with its own tests, review and the owner's yes: (a) access rule and history first, then file details and upload, then the move; (b) downloads; (c) connector and document pages. The hosted connector is published separately after (c).

- (a) The real scans on disk are read by the app's own code, reading only: every comment, title and keyword comes out as Windows shows it, for a sample of 300. The move's report has no photo in which a line is lost: each old line is in the new notes, in the file details, or listed.
- (b) Downloads are read back by a second program and by Windows: Slovak letters, partial dates, faces on the original and on a cropped enhanced version; the picture itself is unchanged, byte for byte outside the details; camera data survives.
- (c) Each tool in the connector's tests with the roles relative, editor and owner; two changes at the same time; the hosted form.
- The first download stays under its limit: reading and writing details loads when needed.
