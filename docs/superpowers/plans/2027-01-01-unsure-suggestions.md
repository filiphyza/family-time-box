# Unsure suggestions Implementation Plan

> Executed natively in one session (superpowers:executing-plans), then one review of the whole branch.

**Goal:** A suggested date, place or person can be unsure, and stays so when it is accepted.

**Architecture:** The mark is the existing `photo.unconfirmed` beside `aiMetadata` / suggested face tags. Relatives' records get `unsure?: true`.

**Spec:** `docs/superpowers/specs/2027-01-01-unsure-suggestions-design.md`

## Global Constraints

- UI in English and Slovak. No new dependencies. New Firestore rules are published before the app.
- Tests: `npm run mcp:test`, `npm run typecheck`, Playwright specs, `npm run test:rules` (CI).

## Review Focus

- An old mark left on an emptied field must not make a certain suggestion unsure.
- The same suggestion sent again without the option keeps its mark.
- Typing another value over an unsure suggestion leaves no mark.
- A namesake of somebody already on the photo.
- An older relative's record without `unsure` still works.

### Task 1: Connector
Files: `mcp/src/suggestions.ts`, `mcp/src/queries.ts`, `mcp/src/tools.ts`, `mcp/README.md`; test `mcp/test/suggestions.test.ts`.
- [ ] `PhotoDetailsInput.dateUnconfirmed?`, `locationUnconfirmed?`: write `unconfirmed.date` / `.location`; alone without a value: error. Same value from Claude with the option: only the mark changes.
- [ ] `FaceInput.unconfirmed?`: writes `unconfirmed.people` when the suggestion brings the person; the same face and person again changes only the mark.
- [ ] `planWithdrawFromPhoto` takes the mark off; `photoDetail` has `unsure: true` on suggestions; `familyUnsureAbout` leaves suggestions out.

### Task 2: Editor and review
Files: `utils/photoDetails.ts`, `components/PhotoEditor.tsx`, `components/ReviewPanel.tsx`, `App.tsx`, `utils/photoReview.ts`, translations; test `tests/unsure-suggestions.spec.mjs`.
- [ ] `withPhotoDetail`: another value typed over a suggestion clears the mark.
- [ ] Two buttons for an unsure suggestion; items confirmed as unsure are left out until the review is started again.

### Task 3: Relatives
Files: `utils/familySuggestions.ts`, `hooks/useFamilySuggestions.ts`, `components/SuggestCorrection.tsx`, `components/FamilySuggestionList.tsx`, `components/HistoryList.tsx`, translations, `firebase/firestore.rules`; tests `tests/family-suggestions.spec.mjs`, `firebase/rules.test.ts`.
- [ ] `FamilySuggestion.unsure?: boolean`, `MAY_BE_UNSURE = ['date', 'location', 'person']`; `applyToPhoto` / `applyToDocument` set the mark; `decide(id, status, certain = false)`.
