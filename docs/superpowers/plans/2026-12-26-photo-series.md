# Photo Series Implementation Plan

**Goal:** Group photos of one event into one gallery tile, switched on in Settings.
**Architecture:** Series live on the photo record; `utils/photoSeries.ts` holds all rules; App narrows the existing gallery to the open series. Edits go through the existing `changePhotos` with its undo.
**Tech Stack:** React 19, TypeScript, Playwright.
**Spec:** `docs/superpowers/specs/2026-12-26-photo-series-design.md`

## Global Constraints
- English and Slovak texts for everything; nothing changes while the setting is off.

## Review Focus
- Cover deleted or filtered out: another photo of the series stands in.
- Two series with the same name ("Vianoce") stay apart.
- Saving stops halfway: the dialog keeps what is left and can retry.
- Coming back from a series far down the gallery: same scroll position.
- Dates of mixed precision (2003, 2003-08-04) in one series.

### Task 1: rules
- [x] `utils/photoSeries.ts`: `collectSeries(photos)`, `groupPhotos(photos)`, `seriesDates(photos, language)`, `putInSeries(photo, series | null)`, `editSeries(photo, id, { name, coverId } | null)`; unchanged photos come back as the same object
- [x] `undoBulkEdit` restores `series`; tests in `tests/photo-series.spec.mjs`

### Task 2: setting, tiles, open series
- [x] `AppSettings.groupSeries`, checkbox in SettingsModal, EN + SK texts
- [x] `components/SeriesCard.tsx`; `PhotoGallery` props `grouped`, `onSeriesClick`
- [x] App: open series, back, Escape, scroll position, search by series name

### Task 3: editing
- [x] `components/SeriesDialogs.tsx`: `AddToSeriesDialog`, `EditSeriesDialog`; button in `SelectionBar`

### Task 4: checks
- [x] typecheck, build, full Playwright suite, look at it on desktop and phone
