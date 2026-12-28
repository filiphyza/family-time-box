# Addresses Implementation Plan

**Goal:** an address for every page, object, mode, search and filter.
**Architecture:** the app's state stays the source. `utils/route.ts` turns a `Route` into an address and back; `hooks/useAddress.ts` keeps the browser's history in step with it and reports Back/Forward; App applies a route once the archive it needs is loaded.
**Spec:** `docs/superpowers/specs/2026-12-28-addresses-design.md`

## Review Focus
- Typing in the search box: few history writes (Safari allows 100 in 30 s), and one Back step for the page.
- Back while a dialog or a changed form is open loses nothing.
- Closing a photo opened from a link stays in the app.
- A link opened signed out, or while photos cannot be read, still opens afterwards.
- An `&edit` link sent to a relative shows the photo, not an error.

### Task 1: addresses
- [x] `utils/route.ts`: `Route`, `parseRoute(search): Route | null` (null: bare), `formatRoute(route): string`, `routeLevels(route): string[]`
- [x] `utils/filterIds.ts`: `filterIds(filters, context)`, `filtersFromIds(ids, context): { filters, missing }`, `shortId(text)`
- [x] `tests/addresses.spec.mjs`: both directions, unknown and sign-in parameters ignored

### Task 2: history
- [x] `hooks/useAddress.ts`: `useAddress(route, ready, show)`; `utils/leaveGuard.ts`: `useLeaveGuard(changed)`
- [x] `components/AddressLink.tsx`; the slideshow's own history entry goes

### Task 3: App
- [x] photos, series, review, slideshow, upload, settings tab, filters, messages (EN + SK)
- [x] documents: open document, page and adding move to App
- [x] tree: person, form and chart reported to App and taken from it
- [x] sign-in keeps the address, sign-out clears it

### Task 4: checks
- [x] Tests for each row of the table and each rule; existing tests use links where buttons became links
- [x] Typecheck, build tests (download limit), full suite, a look in the browser
