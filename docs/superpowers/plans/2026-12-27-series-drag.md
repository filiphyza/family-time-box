# Series Drag Implementation Plan

**Goal:** Drag photos into and out of a photo series.
**Architecture:** `components/SeriesDrag.tsx` wraps both galleries, follows the mouse and reports one drop; App saves it through `changePhotos` and its undo.
**Spec:** `docs/superpowers/specs/2026-12-27-series-drag-design.md`

## Review Focus
- A drag never opens the photo; a click still does.
- Escape during a drag cancels it and does not close the open series.
- Taking out the last photo closes the series; undo brings it back.
- Undated photos: the bar still offers series, by name.
- Saving stops halfway: the rest can be tried again.

### Task 1: rule
- [x] `nearestSeries(photo, series): PhotoSeries[]` in `utils/photoSeries.ts`, by the gap between dates of any precision

### Task 2: dragging
- [x] `SeriesDrag({ enabled, photos, selection, series, language, onDrop(ids, series | null) })`; `data-photo` on `PhotoCard`
- [x] App: `dropPhotos`, message with progress and retry; EN + SK texts
- [x] Tests in `tests/series-drag.spec.mjs`

### Task 3: checks
- [x] Typecheck, build tests (download limit), gallery tests, screenshots in both themes
