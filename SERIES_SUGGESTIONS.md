# Series suggestions

In Review, editors get suggestions of the type **Series**: a series that a photo fits, the date or place its series agrees on, and a new series of photos that belong together. Nothing is saved without a click. The design and its reasons: `docs/superpowers/specs/2026-12-29-series-suggestions-design.md`.

- `utils/seriesSuggestions.ts` has the rules, the weights and `SeriesFinder`. It compares the saved scene fingerprints (`PHOTO_SIMILARITY.md`) on this device in slices of about 8 ms, and keeps what it compared. Suggestions themselves are never stored.
- `hooks/useSeriesSuggestions.ts` runs it 250 ms after the photos stop changing, once the search data is complete.
- `components/SeriesReview.tsx` shows a suggestion. Its answers go through `seriesAnswers` in `App.tsx`, which look at the stored photo again before they write; the line with Undo is shown by the review panel.

A review goes through the photos that waited when it was started. What is found later comes with the next one, as with recognized faces.

## What is remembered

Fields of a photo, signed and in the change history: `notInSeries` (ids of series), `notWith` (ids of photos, written on one of each pair) and `notFromSeries` (`date`, `location`: the declined value). Taking a photo out of a series by hand writes `notInSeries` too; putting it in by hand removes it.

## Weights

Fitted once, on December 29, 2026, on 1,107 photos in 101 series, and kept in the code. With its own series hidden, 923 photos went back to the right series, 8 to a wrong one, and 176 got no suggestion. Before you change a weight or the limit of 0.5, measure this again. Dates mostly rule a series out: an earlier version in which years that only touch counted as close was mostly wrong.

## Faces

When nobody in the archive reaches 0.55 for a face, it is compared with the faces tagged on other photos of its series, from 0.40 and with a lead of 0.10 (`utils/recognizedFaces.ts`). About one in eight of these names is wrong, so they stay suggestions.

Tests: `series-suggestions.spec.mjs` (rules), `review-series.spec.mjs` (screens), `series-answers.spec.mjs` (undo, two devices, joining, history, other archives, roles), `review-faces.spec.mjs`.
