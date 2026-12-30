# Series suggestions in Review: implementation plan

**Goal:** Review suggests a series for a photo, shares what a series agrees on, starts new series, and names more faces within a series.

**Architecture:** `utils/seriesSuggestions.ts` holds the rules and a finder that compares fingerprints in short slices, like `ArchiveFaceMatcher`. `hooks/useSeriesSuggestions.ts` runs it and gives a function `photo → suggestions`, which `reviewItems` turns into items of the type `ai:series`. Answers go through `changePhotos` in `App.tsx`, so the present undo works; the review panel shows the result.

**Spec:** docs/superpowers/specs/2026-12-29-series-suggestions-design.md

## Global constraints

- Weights and limits exactly as in the spec, in the code only.
- Nothing is saved without a click. A change checks the stored photo again before it writes (still no series, still lacks the value).
- No names, ids or pictures of the family in tests, code or commits.
- English and Slovak texts, loaded with the editor and not with the first page.

## Review focus

- A photo answered on another device meanwhile: the click must not overwrite what is there.
- A save that fails for some of the photos: the rest can be tried again, and what was saved can be undone.
- Declined pairs written on one photo only, or on a photo that was joined into another since.
- An archive with thousands of photos and no series yet; a slow phone.
- Typing in the editor while suggestions are worked out again.

## Tasks

1. **Rules** – `types.ts` (`notInSeries`, `notWith`, `notFromSeries`), `utils/photoSeries.ts`, `utils/seriesSuggestions.ts`. Test: `tests/series-suggestions.spec.mjs`, one test for each rule in the spec.
   - `seriesFit(photo, series, similarities)`, `agreedValue(photos, field)`, `lacksValue(photo, field, value)`, `groupPhotosWithoutSeries(photos, pairs)`
   - `class SeriesFinder { update(photos, pause, stopped): Promise<boolean>; suggest: SeriesSuggester }`
   - `joinSeriesSuggestion`, `declineSeries`, `takeSeriesValue`, `declineSeriesValue`, `declineTogether`: `Photo → Photo`
2. **Saving** – `utils/photoDetails.ts` (undo of the new fields), `utils/photoChanges.ts` (two devices), `utils/joinPhotos.ts`, history names. Tests in the same file and `join-photos.spec.mjs`.
3. **Review** – `utils/photoReview.ts`, `components/SeriesReview.tsx`, `ReviewPanel`, `ReviewButton`, `PhotoEditor`, `App.tsx`, `SeriesDialogs` (`leaveOut`), texts. Test: `tests/review-series.spec.mjs`, every button with its undo, a failed save, reload, relatives, phone.
4. **Faces** – `utils/recognizedFaces.ts`. Test: `review-faces.spec.mjs`.
5. **Check on the live archive**, read-only, with the app's own code: at least 900 of 1,107 right, at most 20 wrong; pictures of the suggestions for photos without a series for the owner. Time of one run.
6. **Documents** – `SERIES_SUGGESTIONS.md`; all tests; typecheck; build size.
