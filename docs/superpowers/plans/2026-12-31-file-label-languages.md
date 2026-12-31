# Labels in Picture Files in Slovak and English: Design and Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Downloads write their labels in the language selected in the app; uploads understand both languages whatever the app's language is. Decided by the owner on 2026-12-31.

**Architecture:** One table of labels per language in `utils/fileDetails.ts`. The reader accepts every label of the table, the writer (`utils/downloadDetails.ts`) takes a `language` and uses one column. `components/PhotoEditor.tsx` passes the app's language at the click.

**Tech stack:** TypeScript, React, Playwright as the test runner.

**Approaches considered:** (1) one table that reader and writer share: chosen, the two cannot drift apart. (2) Always Slovak labels plus an English copy in the file: doubles the keywords in Windows. (3) Translating only on screen: people see the file in other programs, not in the app.

## The labels

| Meaning | Slovak (unchanged) | English |
|---|---|---|
| place | `Miesto: X` | `Place: X` |
| person | `Osoba: X` | `Person: X` |
| series | `Séria: X` | `Series: X` |
| print size | `Formát: 9x13 cm` | `Print size: 9x13 cm` |
| calculated size | ` (podľa skenu)` | ` (from the scan)` |
| earlier scan | `pôvodný sken: X` | `original scan: X` |
| date is a guess | `dátum odhadnutý` | `date estimated` |
| the app's photo | `Family Time Box foto: ID` | `Family Time Box photo: ID` |
| date line | `Dátum:` | `Date:` |
| no date | `neznámy` | `unknown` |
| back | `Na rube:` | `On the back:` |
| original comment | `Pôvodný komentár:` | `Original comment:` |
| Claude's comment | `Komentár (doplnil Claude):` | `Comment (added by Claude):` |

## Global Constraints

- Slovak downloads and everything read from today's files stay exactly as they are; existing tests keep passing without changed expectations (calls may get the new argument).
- The written date follows the language too: `formatPartialDate(date, language)`, "15. júla 1989" or "July 15, 1989", with " (?)" when unsure.
- What the family wrote (descriptions, names, places, tags, series, back, imported texts) is never translated.
- Reading ignores case and accents in keywords, as now. Languages may be mixed in one file: `Miesto: Praha` and `Place: Praha` are one place, `Osoba: Eva` and `Person: Eva` one person.
- A file is the app's own only with a label line AND the app's photo keyword, in either language and also in different ones, and without Claude's mark.
- A download of a photo that came from a download in the other language has one set of labels, in the language selected now: no doubled or nested lines, no keywords of the other language left over; the original comment keeps its text and gets the label of the selected language.
- `withoutLabels` protects against the labels of both languages.
- The first download of the app stays under 420,000 bytes gzipped (now 417,333); the limit is never raised. Whatever only the writer needs belongs into code that is loaded on demand.
- No change to access rules, `utils/fileDetailsMove.ts` behaviour or stored data. No names, photo ids or captions of the family in the repository; examples are invented.

## Review Focus

- A keyword of another program, `Date: 1999` or `Format: JPEG`: stays an ordinary keyword. `Format:` with a real print size is understood already today and stays so.
- A comment of another program with the line `Date: …` but without the app's keyword: read as today.
- A tag typed by the family that looks like an English label, `Place: Brno`: written as it is, read back as a place, as the Slovak one is today.
- A description with a line starting `Date:` in a Slovak download: not taken for the app's line when uploaded again.
- The language is switched while the editor is open: the download after the switch uses the new one.

### Task 1: Labels in both languages

**Files:** Modify `utils/fileDetails.ts`, `utils/downloadDetails.ts`, `components/PhotoEditor.tsx`, `FILE_DETAILS.md`; test `tests/file-details.spec.mjs`, `tests/download-details.spec.mjs`, `tests/download-name.spec.mjs`.

**Interfaces:**
- `fileDetails.ts` produces the table and readers; `keywordParts`, `composedByApp`, `suggestionsFromFile`, `withoutLabels` keep their signatures.
- `downloadDetails(photo: Photo, directory: PeopleDirectory, shown: 'original' | 'restored', language: Language): DownloadDetails`; `language` is required.

- [ ] **Step 1: Failing tests, reading.** For each English label the same result as for its Slovak one; mixed languages give one place and one person; `Date: 1999` and `Format: JPEG` stay in `other`; an English app comment gives description and date (year, month and day, unsure, `Date: unknown` with a year in another line gives no date); app keyword in one language and label line in the other is the app's own; without the keyword or with Claude's mark it is not.
- [ ] **Step 2: Failing tests, writing.** In English: complete keywords and comment of one full photo, literally, for a whole day, a month, a year, an unsure date and no date; both versions of `Comment (added by Claude):` and `Original comment:`. Slovak output of the same photo unchanged. Round trips sk → en → sk and en → sk → en over `toFileDetails`: same meaning, no leftovers, no nesting, original comment complete. Descriptions with lines that look like labels of either language survive.
- [ ] **Step 3: Failing browser test** in `tests/download-name.spec.mjs`: the app in English saves `Place: ` and `Date: `, and after switching the language to Slovak `Miesto: ` and `Dátum: `.
- [ ] **Step 4: Run them, see them fail for the right reason.**
- [ ] **Step 5: Implement**, then the listed specs plus `write-metadata`, `file-metadata`, `file-upload-details`, `file-details-section`, `file-details-move`; `npx tsc --noEmit`; `npm run build` and the size of the first download through `tests-build/loading.spec.mjs`; `npm run build:functions`.
- [ ] **Step 6: `FILE_DETAILS.md`:** the Downloads section names both languages (a small table of the labels), says that uploads understand both, and that the functions `analyzeNewPhoto` and `analyzeArchive` have to be published before the app, because they read the same keywords.
- [ ] **Step 7: Commit.**

## Releasing it

Functions `analysis:analyzeNewPhoto` and `analysis:analyzeArchive`, by name, then the app. Each only with the owner's yes. Without the functions, the one name in an English file is not used for the face on the photo when the server analyses it.
