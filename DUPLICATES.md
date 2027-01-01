# Duplicates, damaged scans and rescans

The app looks for prints that were scanned more than once and proposes the pairs. An editor or the owner says for each pair *Separate shots*; only the owner can say *Same picture*, which joins the two photos into one that keeps both scans. Nothing is joined or deleted by itself, and an upload never waits for the check. Why it is built this way is in `docs/superpowers/specs/2026-12-28-duplicates-design.md`.

**Finding pairs** runs in a worker in an editor's or the owner's browser while the archive is open (`hooks/useDuplicateCheck.ts`), newest uploads first. Jobs shows its progress, Pause/Resume and Retry. It compares original scans, never enhanced versions, because those change the picture. The preview stands in for the original when it was made from it. There are three steps, in `utils/duplicateSearch.ts`:

1. A gray copy of each original, 64 pixels at its longest side, is saved with the photo's search data as `duplicateCheck`.
2. The copies are compared at 16 x 16 pixels, in four turns and also with parts of each other. The 3 most similar photos with at least 0.70 are the shortlist of a photo.
3. Those are lined up with `alignImages`, at 384 pixels. Pairs from 0.55 are saved with the place of one scan in the other, and shown.

The first run loads the original of every photo with an enhanced version. The worker keeps up to 100 of them as they are compared (about 45 MB at most, until the run ends), so each is loaded about once. A page that was opened earlier does not replace what another device has compared meanwhile.

A result belongs to the revisions of both originals and to `DUPLICATE_VERSION`. Raise that number when the method changes, and everything is compared again. No limit separates duplicates from look-alikes: different photos reached 0.856. The similarity therefore only decides what is shown and in what order. Below 0.86, *Add a better scan* and *Show this one* also ask before they move face tags to the other scan. Joining does not ask: somebody has just compared the two pictures.

**Joining** is decided in `utils/joinPhotos.ts` (what two photos become, what has to be asked) and carried out in `services/scanStorage.ts`. The order is fixed: copy the pictures to the kept photo, save the kept photo, move portraits in the family tree, delete the other photo last. If it stops on the way, both photos are still there, and joining them again finishes it. Every step works on the record as it is stored, and stops when a photo was changed elsewhere. *Add a better scan*, *Show this one*, *Make it a photo of its own* and *Delete this scan* use the same steps.

A third scan may have been found similar only to the photo that is gone. The background check then compares it with the kept photo, this one pair only, and it is offered if the two reach 0.55. If not, for example because the two scans show different parts of the print, it is not offered. Pairs that were called separate shots stay separate, also when that was said about the photo that is gone.

**A better scan:** a photo that the connector added with `upload_photos` and `rescanOf` (local connector only) makes a pair with the photo named there, whatever the check says. It stands before the others, is marked *Added as a better scan* and counts on the button. If the check has not lined the two up, that is done when the pair is shown. If they cannot be lined up, they can still be joined: the names stay on the photo, and the face tags without a place are listed before. *Separate shots* ends the pair for good. After 20 seconds, or when a picture cannot be loaded, the join screen says that the two could not be compared and offers to try again; joining is possible all the same. The added scan is preselected there, unless it needs rescanning. That decides only which picture is shown: where the two photos disagree about the date, place, description, series or the name of a face, the answer of the old photo is preselected, because the new one often has only what its file says. Whether a value both have is unsure is also decided by the old photo. Once the two are joined, `rescanOf` no longer names the other photo; if that one was itself added as a better scan of a third, the joined photo is marked as a better scan of the third. A photo can be marked as a better scan of one photo only: if both were better scans of different other photos, only the mark of the photo that stays is kept.

**Decisions are saved in the background**, one after the other (`DuplicatesDialog.tsx`): the next pair comes at once. Pairs that share a photo with one that is being saved wait, and one that fails comes back next with its answers. The window cannot be closed until all are saved, as an edit of a photo that is being joined would be lost. Everything stops while a phone keeps the browser in the background, and goes on afterwards.

**An unfinished join** is known by `mergedIds` naming a photo that is still there. Such a pair is offered before all others. A better scan is always the second of the two; otherwise the photos keep the sides that the check gave them.

**Fields of a photo:** `otherScans` (the scans that are not shown; the shown one stays in `originalUrl`), `mergedIds` (photos joined into this one; their old addresses open it), `separateFrom` (photos that are separate shots, written on one of the two), `rescanOf` (the photo this one was added as a better scan of) and `needsRescan` (about the shown scan; `false` when somebody switched the mark off, so that the app does not set it again). The connector can set and clear it, too (`set_needs_rescan`), at once and only when the user asked for it; it never joins photos. In edit mode the tile of a marked photo shows the mark, and so does a closed series when one of its photos that the filters show has it.

**Scans that break off** have a band of one colour, at least 5 % deep, along a whole edge (`utils/brokenScan.ts`). TIFFs are checked at upload on their exact pixels. Other files are checked in the background, where only black counts. Photos uploaded before December 29, 2026 are not marked.

**Releasing it**, in this order:

1. Publish the Firestore rules (command below).
2. Publish the app.
3. The owner reloads the app on every own device before joining anything. A page that is still open from before has the old *Replace original*, which saves the whole photo as that page knows it and can undo what was joined.
4. Let the first run finish on a computer: it goes through the whole archive.

The app works with the old rules, but they do not stop an editor from changing `otherScans` or `mergedIds`, and a lost entry means a lost scan. Merging to `main` publishes the app, so do this first:

```powershell
npx firebase-tools deploy --only firestore:rules --project <projectId>
```

## Measured

On December 28, 2026, with the 1,657 photos of the family archive, where 38 pairs are known to be duplicates. The first column used the preview of every photo. The second used the original scan for the 89 photos with an enhanced version, as the app does; these came from the scanned TIFF files, as the stored originals were not at hand.

| | Previews | Originals | Target |
|---|---|---|---|
| Known pairs shown | 36 of 38 | 36 of 38 | at least 36 |
| Pairs shown altogether | 84 | 84 | at most 150 |
| Shortlist | 2,523 pairs | 2,549 pairs | |

The two missing pairs are lost in the shortlist. One of the other pairs shown, the most similar at 0.95, looks like a duplicate that the list of known pairs does not have. All 10 known broken-off scans were marked, and none of 50 others.

To measure again after a change, with a folder of pictures named by photo id and a list of the known pairs, both kept outside the repository: `node scripts/check-duplicates.mjs --previews <folder> --reference <reference.json>`. It prints numbers only.

Tests: `duplicate-search`, `duplicate-check`, `duplicates-dialog`, `join-photos`, `join-photos-screen`, `scan-storage`, `replace-original` and `needs-rescan` in `tests/`, and `firebase/rules.test.ts` for the roles.
