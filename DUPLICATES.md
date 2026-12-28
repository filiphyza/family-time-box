# Duplicates, damaged scans and rescans

The app looks for prints that were scanned more than once and proposes the pairs. An editor or the owner says for each pair *Separate shots*; only the owner can say *Same picture*, which joins the two photos into one that keeps both scans. Nothing is joined or deleted by itself, and an upload never waits for the check. Why it is built this way is in `docs/superpowers/specs/2026-12-28-duplicates-design.md`.

**Finding pairs** runs in a worker in an editor's or the owner's browser while the archive is open (`hooks/useDuplicateCheck.ts`), newest uploads first. Jobs shows its progress, Pause/Resume and Retry. It compares original scans, never enhanced versions, because those change the picture. The preview stands in for the original when it was made from it. There are three steps, in `utils/duplicateSearch.ts`:

1. A gray copy of each original, 64 pixels at its longest side, is saved with the photo's search data as `duplicateCheck`.
2. The copies are compared at 16 x 16 pixels, in four turns and also with parts of each other. The 3 most similar photos with at least 0.70 are the shortlist of a photo.
3. Those are lined up with `alignImages`, at 384 pixels. Pairs from 0.55 are saved with the place of one scan in the other, and shown.

A result belongs to the revisions of both originals and to `DUPLICATE_VERSION`. Raise that number when the method changes, and everything is compared again. No limit separates duplicates from look-alikes: different photos reached 0.856. The similarity therefore only decides what is shown and in what order. Below 0.86 the app also asks before it moves face tags to another scan.

**Joining** is decided in `utils/joinPhotos.ts` (what two photos become, what has to be asked) and carried out in `services/scanStorage.ts`. The order is fixed: copy the pictures to the kept photo, save the kept photo, move portraits in the family tree, delete the other photo last. If it stops on the way, both photos are still there, and joining them again finishes it. Every step works on the record as it is stored, and stops when a photo was changed elsewhere. *Add a better scan*, *Show this one*, *Make it a photo of its own* and *Delete this scan* use the same steps.

**Fields of a photo:** `otherScans` (the scans that are not shown; the shown one stays in `originalUrl`), `mergedIds` (photos joined into this one; their old addresses open it), `separateFrom` (photos that are separate shots, written on one of the two) and `needsRescan` (about the shown scan; `false` when somebody switched the mark off, so that the app does not set it again).

**Scans that break off** have a band of one colour, at least 5 % deep, along a whole edge (`utils/brokenScan.ts`). TIFFs are checked at upload on their exact pixels. Other files are checked in the background, where only black counts. Photos uploaded before December 29, 2026 are not marked.

**Releasing it:** publish the Firestore rules before the app. The app works with the old rules, but they do not stop an editor from changing `otherScans` or `mergedIds`, and a lost entry means a lost scan. Merging to `main` publishes the app, so do this first:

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
