# Duplicates, damaged scans and rescans: design

**Why:** the same print is sometimes scanned twice, so the family tags and dates it twice, and the two copies drift apart. A check of the live archive on 2026-12-28 found 36 pictures stored more than once (37 surplus photos of 1,657). In 6 of them the copies have different people, in 2 different dates. Some scans also break off part-way and need a rescan that nobody tracks. The app has none of those today; their rescans are in.

This is part 1 of 3 of the owner's "recognition handover". Part 2 is occasions (grouping and suggesting for a group), part 3 file details and the Claude connector.

**Goals**
- The app finds likely duplicates, in new uploads and in the whole archive, and the family decides about each.
- Joining two copies loses nothing: no scan, name, date, note or enhanced version.
- A better scan can take the place of an old one without tagging again.
- Damaged scans are marked and can be listed.

**Not goals:** grouping photos of one occasion; duplicate documents; asking a paid AI; changes to the Claude connector.

**Must never happen:** an upload that is refused or held up; photos joined or deleted without the owner's click; a scan deleted by joining.

## Approaches

- **Two scans of one print:** *one photo that holds both scans* (**chosen by the owner**: details exist once and cannot drift apart); two linked photos (simple, but everything is still entered twice); delete the worse scan (loses a scan that may show more of the print).
- **How to find them:** *a loose shortlist, then lining the two pictures up* (**chosen**); a fingerprint score alone, with the handover's limit of 0.85 (finds 22 of the 36, because the others are cropped, framed or enhanced differently); asking an AI about each pair (costs money and sends the photos out).
- **Where it runs:** *in the background in an editor's or the owner's browser, like the scene fingerprints* (**chosen**: one way for the app, the connector's uploads and archives without a server); a server function (works with the app closed, but not for archives in a browser or folder, and is a second place to maintain). The server already makes scene fingerprints; it only does not compare. Photos added through the connector are therefore checked when an editor or the owner next opens the app.

## What people see

| | Relative | Editor | Owner |
|---|---|---|---|
| Likely duplicates; "Separate shots" | – | yes | yes |
| "Needs rescanning" mark and filter | – | yes | yes |
| Join two photos, change the main scan, add a better scan, separate again, delete a scan | – | – | yes |

**Finding.** Uploads work as today. When the check is through with new photos and found something, a notice says "2 new photos look like ones you already have" with *Compare*. In Photos, a *Duplicates* button beside *Review* shows how many pairs wait; it is missing when none do. The Jobs window shows the check's progress.

**Comparing.** One pair at a time, best match first:

```
Same picture?                                   3 of 36
+---------------------+   +---------------------+
|        scan A       |   |        scan B       |
+---------------------+   +---------------------+
 [face] [face] [face]      [face] [face] [face]
 1967 · place              1967-01-21 · place
 3 people                  5 people
 3012 x 2076               3924 x 2784
[ Same picture ]  [ Separate shots ]  [ Later ]
```

- The faces are enlarged cut-outs of the same spots in both pictures, since a different expression is what tells two shots apart. Without detected faces there are none. Zoom works on both pictures together.
- *Separate shots* is remembered for everybody, and the pair is not shown again. It can be taken back from either photo's editor.
- *Later* only goes on to the next pair.
- Editors see *Same picture* greyed out, with "Only the owner can join photos".

**Joining.** *Same picture* opens one more step:
- Which scan is shown: the one with more pixels is preselected. Its photo is the one that stays, with its address.
- Only what disagrees is asked, with both values. A more precise date that agrees with the other ("1967-01-21" and "1967") is preselected. For descriptions and notes there is also "Keep both".
- Then it says plainly: "Two photos become one. Both scans are kept."

**Afterwards** the photo's editor has a *Scans* section when there is more than one: small pictures with file name and size, and for the owner *Show this one*, *Make it a photo of its own* and *Delete this scan* (asks first; cannot be undone). Everywhere else the photo looks like any other.

**A better scan.** Today's *Replace original* becomes *Add a better scan*. It keeps the old scan and its enhanced version under *Scans*, shows the new one, and moves the face tags to where the faces are on it. If the two pictures cannot be lined up, it says so before saving and offers: keep the positions as they are, or cancel.

**Needs rescanning.** It belongs to a scan, and a photo has the mark of the scan it shows. A switch in the photo editor, with a small mark on the tile in edit mode and a filter in the toolbar, which the address keeps. A closed series shows the same mark when at least one of its photos has it; like the number on the tile, that counts the photos that the filters show. The app sets it by itself on a new photo whose scan breaks off, says so in the upload notice, and never sets it again on that scan once someone switched it off. It does not go through the photos that are there already. A better scan starts without the mark, and the old one keeps its own.

## Rules for joining

| Detail | Result |
|---|---|
| People, tags | all from both; a person counts once (tree id first, then name) |
| Date, place, description, notes | the same: kept. One empty: the other one. Different: asked |
| Marked as not certain | stays only if the kept value was uncertain wherever it was recorded |
| AI suggestions still waiting | kept only for details that are still empty |
| Face tags, rejected faces | moved to the shown scan. Two tags on one face with the same person: one. With different people: asked |
| Face tags of a scan that cannot be lined up | the person stays on the photo, the position is dropped; the step before joining says for whom |
| Enhanced version | stays with its own scan |
| Needs rescanning | stays with its own scan. A scan with the mark is never the preselected one |
| Series | one has it: kept. Different ones: asked |
| Upload date | the earlier one |
| Portraits in the tree cut from the removed photo | point to the kept photo, crop moved along |
| Relatives' suggestions still waiting | are shown at the kept photo, found through its `mergedIds`; the suggestion records do not change |
| Links to the removed photo | open the kept one |

Three copies are joined two at a time.

**If something fails half-way,** nothing may be lost, and doing it again finishes the job. So the order is: copy the images to the kept photo; save the kept photo; point the portraits to it; delete the other photo last. Joining stops with a message when either photo was changed elsewhere since the comparison opened, or the archive cannot be reached.

## Data

New optional fields of a photo:
- `otherScans`: list of `{ id, originalUrl, fileName, width, height, needsRescan?, restoredUrl?, restoredFrame? }`. The shown scan stays in `originalUrl` and `restoredUrl`, so everything that reads photos works unchanged.
- `mergedIds`: ids of photos joined into this one. An address with such an id opens this photo.
- `separateFrom`: ids of photos the family called separate shots; written on one photo of the pair, read from both.
- `needsRescan`: about the shown scan: `true`, or `false` when someone switched it off.

These four are entered details, so they are signed and in the change history; it shows scans by file name. What the check found is computed and belongs beside the scene fingerprint in `photoIndexes`, with the revision of both originals and the version of the method, so it is redone only when one of them changes.

- Image files of other scans live in the kept photo's own folder, under names that begin with `original`. The nightly clean-up keeps every file a record links to, and the storage rules let only the owner replace or delete such files. Files are copied, not linked, because deleting a photo in the cloud deletes its folder.
- The Firestore rules must refuse an editor who removes or changes entries of `otherScans` or `mergedIds`.
- Archives in a browser or folder do the same with their own files. `scripts/upload-archive-to-firebase.mjs`, which copies a folder archive to the cloud, must bring the other scans too. The repository has no other export or backup.

## How it finds pairs

**What is compared** is always the original scan, as a small grey copy, never an enhanced version: enhancing changes the picture, and a result must not go out of date with it. Where a photo has no enhanced version, its preview is that copy already. For the others (89 today) the original is loaded once and the small copy kept with the fingerprint.

Measured on previews of the live archive, which for 4 of the 36 pictures include an enhanced version; these have to be measured again: 38 true pairs (one picture is there three times), and the 60 most similar pairs that are not duplicates.

1. **Shortlist.** A grey copy of each original, 64 pixels at its longest side, kept beside the scene fingerprint. Copies are compared at 16x16, in all four rotations, the whole of one picture also with parts of the other (85 % of the width, the height or both), because the scans that are missed otherwise differ in cropping. A photo's 3 most similar ones with at least 0.70 go on: about 2,400 pairs in the whole archive, 36 of the 38 true ones among them. The fingerprint's own 16x16 picture alone found 35 in the first 5. The best rotation is applied before lining up, which handles only cropping and stretching, and to the positions of faces.
2. **Lining up** with `alignImages` (`utils/imageAlignment.ts`), both ways round. It scores 37 of the 38 at 0.57 or more. The highest pair that is *not* a duplicate scores 0.85, so no limit separates them: the score only decides what is shown, and in what order.
3. **Shown from 0.55.** From a random sample of 400 other pairs, about 60 wrong ones will be shown beside the 36 true ones.

Lining up takes about 0.9 s for a pair, both ways. The whole archive therefore takes about half an hour once, in the background, and must be able to stop and go on; new photos are checked first. It runs in a worker and never while the user waits for something.

**Scans that break off:** a band across the full width or height at an edge, at least 5 % of the picture, in which all pixels are exactly the same. Checked on the full-size picture at upload, before it is compressed; for JPEGs and photos from the connector in the background check, where only black counts, as JPEG adds slight noise and white paper can be perfectly even. Tried on all 1,855 TIFFs on the owner's disk: it finds the 7 known broken-off scans and 3 that nobody had noted, all black at the bottom and at least 9 % of the height, and marks nothing else.

## Done when

- On the live archive, read-only, the check proposes at least 36 of the 38 known pairs and no more than 150 pairs altogether. If it cannot do both, the owner hears the numbers before release. The reference lists (pairs, look-alikes, broken-off scans) are private, on the owner's computer in `E:/Photos/pair-check/reference.json`. The archive is read through the local connector.
- The 10 broken-off scans in the reference list are marked when uploaded to a test archive, and 50 ordinary ones are not.
- Tests cover each row of the joining table, a failure after each step, all three kinds of archive, the rules for each role, and that the nightly clean-up leaves other scans alone.
- The first download of the app does not grow noticeably; the new screens load when opened.
- Slovak and English texts; works on a phone, with the pictures one above the other.

## Builder's calls

- "Same occasion" and "unrelated", two answers in the handover, are one answer here: *Separate shots*. Part 2 finds occasions by itself.
- The photo with the shown scan is the one that stays.
- Relatives do not see other scans on screen, though their browser receives the links.
- "Make it a photo of its own" gives the new photo the present details of the joined one, since those from before exist only in the history. It is then marked as a separate shot.
- Mirrored duplicates are not looked for: the archive has none.
- Names of functions and files and the wording are open.
