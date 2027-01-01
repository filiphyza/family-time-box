# Family Time Box MCP connector

A local [MCP](https://modelcontextprotocol.io) server that lets Claude read the family archive
(search photos, look at them, explore people and the family tree) and **suggest** additions.
Suggestions never change family data. They wait for a person to confirm or dismiss them in the app.
Some things it saves at once, but only when you ask for that change: notes, file details, marks, photo series and documents (letters, IDs, magazines…).
Claude is told so in the connector's instructions and in the description of each of these tools.

It comes in two forms with the same tools: this local server for Claude Code and Claude Desktop on one computer, and a
[hosted connector](#hosted-connector-claudeai-web-and-phone) in the app's Firebase backend for claude.ai on any device.

## Set up

From the app folder (`ancestrylens-app`):

1. **Sign in once.** This builds the server and opens a page on `http://localhost:4180`. Sign in there
   with the Google account you use for Family Time Box:

   ```powershell
   npm run mcp:login
   ```

   It only saves the sign-in if that account can read the archive (it must be invited in the app, *Settings › People*).
   Suggestions are written as this account, so its role applies: relatives can read, editors and the owner can also suggest and add.
   The sign-in is stored in `%USERPROFILE%\.family-time-box-mcp\credentials.json`. Treat that file like a password.
   Delete it to sign the connector out.

   The Firebase web config comes from the `FIREBASE_CONFIG` repository variable through the GitHub CLI.
   Without `gh`, pass it yourself: `npm run mcp:login -- --config '{"apiKey":...}'`, or set `FTB_FIREBASE_CONFIG`.

2. **Register it with Claude.**

   - Claude Code:

     ```powershell
     claude mcp add --scope user family-time-box -- node E:/Photos/ancestrylens-app/mcp/dist/server.mjs
     ```

   - Claude Desktop: add this to `%APPDATA%\Claude\claude_desktop_config.json`, then restart Claude:

     ```json
     {
       "mcpServers": {
         "family-time-box": {
           "command": "node",
           "args": ["E:/Photos/ancestrylens-app/mcp/dist/server.mjs"]
         }
       }
     }
     ```

After pulling changes, run `npm run mcp:build` to rebuild `mcp/dist/server.mjs`.

## Tools

### Reading

| Tool | What it does |
|---|---|
| `archive_overview` | Totals, photos per decade, gaps (undated, no people, unnamed faces), top people, places and tags |
| `search_photos` | Words (accents ignored; also in what the files say), person, tag, series, place, date range, gaps, photos to be scanned again; paged |
| `list_series` | Photo series: name, dates, number of photos, cover |
| `get_photo` | Metadata and notes, confirmed vs unconfirmed AI suggestions, detected vs named faces, series, needs rescanning, other scans, better scans that wait under Duplicates (`betterScansWaiting`, and `rescanOf` on the new photo), and the [file details](../FILE_DETAILS.md) of each scan |
| `view_photo` | Thumbnails (up to 8), or the restored or original scan (up to 2; over 3.75 MB falls back to the thumbnail) |
| `list_people` | Family tree people with relationships to the person who is signed in and photo counts, plus names tagged but not in the tree |
| `get_person` | Names, dates, places, parents, partners, siblings, children, photos; `relativeTo` gives how two people are related |
| `get_family_tree` | The tree as people and families, optionally only near one person |
| `list_tree_suggestions` | Family-tree suggestions waiting for review |
| `search_documents` | Documents by words, author or recipient, place, date range, or missing name; paged |
| `get_document` | Name, date, place, authors, recipients, description, notes and the list of pages |
| `view_document` | Pages as thumbnails (up to 8), or original or restored scans (up to 2). The local server shrinks scans over 3.75 MB to 2000 px; the hosted one falls back to the thumbnail |

Two photos of one print can be joined in the app. The id of the one that is gone still works in every tool, for one photo, in lists, as cover or as
evidence, and means the photo it was joined into (`mcp/src/photoIds.ts`). The answer then has `joined`: "<old id> was joined into <new id>". Two ids
that lead to the same photo count once.

### Suggesting

| Tool | What it does | Where the family reviews it |
|---|---|---|
| `suggest_photo_details` | Date, place and/or description (caption) for a photo, or for up to 50 with `photos`: then the answer has a line for each | Photo editor: violet "AI suggested" box with Confirm |
| `suggest_face_name` | Who a face is (a detected face from `get_photo`, or x/y) | Photo editor: dashed name chip with Confirm, or × to remove |
| `suggest_relative` | Add a parent, spouse or child (new or existing person) | Family tree: **Suggestions** button → Confirm / Dismiss |
| `suggest_person_details` | Birth/death dates, places, maiden name, gender | Family tree: **Suggestions** button → Confirm / Dismiss |
| `withdraw_suggestion` | Takes back one of Claude's own pending suggestions | — |

A date, place or face that Claude is not sure of is suggested with `dateUnconfirmed`, `locationUnconfirmed` or `unconfirmed`. The app then offers two buttons: *Confirm as unsure* keeps the mark, *It's certain* does not. The same suggestion sent again with `true` or `false` changes only the mark.

### Editing directly

| Tool | What it does |
|---|---|
| `add_photo_notes` | Adds a paragraph to a photo's internal notes, under the heading "Poznámka (Claude, 22. 12. 2026):" |
| `edit_photo_note` | Replaces one paragraph that Claude wrote, or removes it with `remove: true` |
| `update_file_details` | Path, original scan, print size and text on the back, for the scan that is shown; an empty text removes a detail. What is there is only replaced or removed with `replace: true` |
| `set_needs_rescan` | Sets or clears "Needs rescanning" on up to 50 photos |
| `mark_photo_unconfirmed` | Marks a photo's date, place or people as something the family is not sure about |

- These save at once, without a review step, so Claude uses them only when the user asked for that change, and says what it saved.
- The mark of a guess can be set but not cleared: the family does that in the app.
- Several photos in one call (`set_needs_rescan`, `suggest_photo_details` with `photos`): the answer has a line for each, and one that fails does not stop the others.
- A paragraph of the notes counts as Claude's when its first line names Claude and a date in brackets. All others are refused. An
  empty line ends a paragraph, so Claude's text is stored without empty lines. The date is the day in Slovakia.
- A replacement keeps a clear heading: the mark at the very start, or words without punctuation before it and ":" after it
  ("… (Claude, 22. 12. 2026) k fotke:" too, as a whole line). Any other first line may be a sentence, so it is replaced too and gets the usual heading. New text with
  other brackets that name Claude is refused, and so is a heading in bold with the colon inside it (`**Poznámka (Claude, …):**`).
  A whole first line `**Poznámka (Claude, …)**:` is accepted as a heading and kept, with today's date.
- The file's own texts (title, comment, keywords…) cannot be changed.
- File data belongs in `update_file_details`, not in notes. A value that is there is refused, with its text in the message, unless called with `replace: true`; a print size that was only calculated counts as empty. The answer has the old and the new values.

| Tool | What it does |
|---|---|
| `create_series` | Makes a photo series from 1 to 50 photos, optionally with a cover |
| `update_series` | Renames a series, sets its cover, adds and takes out photos (up to 50 in one call) |
| `dissolve_series` | Ends a series; its photos stay |

- These save at once too, and only when the user asked for it. The rules are the app's own (`utils/photoSeries.ts`), and all of it is in the change history.
- A photo in another series is refused unless called with `move: true`. A new name that another series has is refused.
- The answer has a line for every photo, and `saved` says whether this call changed anything. When no
  answer came to a save, the archive is read again to see; only if that fails too is `saved` "unknown". After an interruption `note` says
  how to finish the rest: the same call with the id of the series (its name may be another one by then), and after
  `create_series`, which is refused once the series exists, a call of `update_series`. When a repeated `dissolve_series` says "There is no series", it is done.
- A call with many photos begins no new save after 80 seconds, reading the archive included, because the hosted connector ends a
  request after 120 seconds without an answer. The rest has the line "Not tried", and the same call again goes on; every call saves at least one photo. This applies to `set_needs_rescan` and `suggest_photo_details` with `photos`, too.
- When photos to be added could not be, the last photos of a series are not taken out in the same call, so it is not lost.

### Uploading

| Tool | What it does |
|---|---|
| `upload_photos` | Adds local image files (absolute paths, up to 50 per call) to the hosted archive, like the app's **Upload** button, with their [file details](../FILE_DETAILS.md) |

It follows the app's upload (`utils/imageUpload.ts`; the shared, browser-free part is `utils/imageUploadCore.ts`):
- JPEG, PNG, GIF, WebP, BMP and AVIF are stored unchanged. A TIFF becomes a full-size JPEG (quality 95) of its first page, turned upright and placed on white, named `*.jpg`. One that breaks off is marked as needing a rescan, and the answer says so.
- Every file has a line in the answer. If the sign-in is refused in the middle, the rest is listed as not uploaded, with the reason.
- What the file says is read by the app's own functions (`utils/fileMetadata.ts`, `utils/fileDetails.ts`), so the date, the unsure mark and the suggestions are the same. The path is kept as it was given. Without `automaticSuggestions: true` a photo is like one uploaded with suggestions set to manual, as the connector cannot know the app's setting.
- The file details go to `photoFiles/<id>`, saved together with the photo. Where the archive does not take them, the photo is saved without them, and the answer says so.
- `rescanOf` with the id of a photo says that the one file is a better scan of it. The new photo then stands first under **Duplicates**, next to the other one ([DUPLICATES.md](../DUPLICATES.md)). An unknown photo or more than one path is refused before anything is stored. If that photo was joined into another one, the mark names the one that is there now, and the answer says so.
- The colours of a TIFF follow the colour profile in it, as the JPEG has none (`utils/scanColours.ts`, shared with the app). Without a profile, or with one of another kind, the numbers stay as they are.
- The image goes to `photos/<id>/original` in Storage, then the photo record is created with no people or tags. `automaticSuggestions: true` marks it like an upload in the app's Automatic mode.
- Faces, scene similarity and the thumbnail are made by the app the next time it is open, as for any upload.
- Like the app, it does not skip duplicates; a result flags `sameNameInArchive`. It only uploads to the hosted archive (not with `--folder`), with the signed-in family account, so the Storage rules (editors and the owner only, images below 60 MB) apply.
- Difference: the connector encodes JPEGs with `jpeg-js` (no chroma subsampling), so converted TIFFs are about 1.8× larger than the same scan uploaded in the browser.

### Documents

| Tool | What it does | Where |
|---|---|---|
| `update_document` | Sets the name, date, place, authors, recipients, description, notes and unconfirmed marks | Local and hosted |
| `create_document` | Makes one document from local scans (up to 20 files per call, in the given order), optionally with its details | Local only |
| `add_document_pages` | Adds local scans to the end of a document | Local only |

- These save at once, without a review step, and only when the user asked for it. `update_document` refuses to replace or clear a value, or to drop a person, unless called with `replace: true`.
- Every page of a TIFF becomes a page. If any file cannot be read, nothing is saved.
- Previews are made for JPEG and TIFF scans. Other formats use the scan itself as the preview.
- Removing or reordering pages, moving one to another document, restoring them and deleting documents is done in the app.

People and names:

- People may share a name; full name, maiden name and birth date together must be unique. `suggest_relative` refuses a
  name that is taken when these details differ, unless `newPerson: true` says it is someone else.
- Results carry a `label` with the years as the app shows them, "Ján Hyža (1930 - 1999)". "?" is an
  unknown year; "(1960)" is someone the family marked as still living (only the app can set that).
- `suggest_relative` returns the new person's `personId` right away. Further suggestions can use it, so several generations
  can be proposed without confirming each layer. The app lists such a branch together, with **Confirm all**; dismissing or
  withdrawing a person takes everything that builds on them along.

Safety rules, enforced by the connector:

- A suggestion only fills an empty field or replaces another unconfirmed suggestion. Anything the family entered
  or confirmed is never changed. A tree detail that differs from an existing one is refused.
- A suggestion that comes from the photo's own file ("From the file") is not replaced either, and `suggest_face_name`
  refuses a photo while the name in its file still waits for the app. Connectors before version 2.6.0 do neither.
- Photo suggestions use the app's existing AI markers (`aiMetadata`, `aiSuggested` face tags), with
  `suggestedBy: "Claude"` and an optional reason. Until confirmed they are not reported as facts, and they are not used as evidence.
- Tree suggestions are kept in their own record (Firestore `archive/treeSuggestions`), never inside the tree, so a tree save
  cannot lose them and they cannot be mistaken for family data. They are checked against the tree when made and again
  when confirmed. One that no longer fits is shown with the reason and can only be dismissed.
- Every write changes only its own fields, and only if the record has not changed since it was read; otherwise it reads again and
  re-checks, three times for a photo. Before each write, the record as it was is appended to `%USERPROFILE%\.family-time-box-mcp\backups\<date>.jsonl`.
- `withdraw_suggestion` only removes Claude's own pending suggestions.
- Suggestions and direct edits can only be saved to the hosted archive. With `--folder`, those tools refuse.

The app loads data when it opens, so reload it to see new suggestions. A tab that was opened before a photo
suggestion arrived still has the old copy of that photo. Editing the same photo there saves that copy and drops
the suggestion (nothing confirmed is lost). Suggested captions and the tree's Suggestions
button need an app build that includes them. The older live site shows a suggested caption as ordinary text.

## Hosted connector (claude.ai, web and phone)

The same tools also run in the app's Firebase backend as the Cloud Function `mcp`. Add it in claude.ai as a
custom connector. Everyone who has access to the archive can then connect with their own Google account, from any
device. A relative can search and look, without the internal notes and file details; for a correction, Claude sends them to
*Suggest a correction* in the app. Someone who signs in with an email link has no Google account to connect with. Uploading photos and adding document scans is not offered there (the server cannot see your disk).

How sign-in works:

- Claude registers itself and sends you to a sign-in page served by the function. Sign in with Google, like in the
  app. The function checks their member record (Firestore `members/{email}`) and sends Claude back with a one-time code.
- Claude trades the code for an access token (1 hour) and a refresh token (30 days, replaced on each use). Codes
  and tokens are stored only as SHA-256 hashes, in the `mcp*` Firestore collections. The app's security rules never expose these collections.
- The member record is checked at sign-in, on every refresh, and on every request (cached for a minute). Removing
  someone cuts them off within a minute, and another role applies within a minute. To sign everyone out at once, delete the `mcpTokens` collection.
- Sign-in only sends codes to `claude.ai`, `claude.com` or a loopback address (Claude Code). `MCP_REDIRECT_HOSTS`
  in `functions/.env` changes the hosts, comma-separated.
- Every change is written in a Firestore transaction, with an entry in `mcpBackups`: who, which fields, and the
  record as it was.

### Deploy (once, about 10 minutes)

From the app folder, with the photo-analysis setup from `functions/README.md` in place (region in `functions/.env`):

1. **Give the sign-in page the app's web API key.** It is the `apiKey` in the `FIREBASE_CONFIG` repository
   variable, and it is not a secret. This adds it to `functions/.env`:

   ```powershell
   $config = gh variable get FIREBASE_CONFIG | ConvertFrom-Json; Add-Content functions\.env "MCP_WEB_API_KEY=$($config.apiKey)"
   ```

2. **Deploy the function.** The build runs first:

   ```powershell
   npx firebase deploy --only functions:analysis:mcp --project family-time-box
   ```

   The CLI (and the Firebase console) shows a `cloudfunctions.net` address. Do not use it: OAuth needs the root
   of the address, and that one is a path on a shared host. Use the function's Cloud Run address instead,
   `https://mcp-<project number>.<region>.run.app` (for this project: `https://mcp-692417611400.europe-west1.run.app`).
   Opening it shows a short page with the connector URL.

3. **Allow sign-in on that address.** Go to the Firebase console → *Authentication* → *Settings* → *Authorized
   domains* → *Add domain*, and add `mcp-<project number>.<region>.run.app` (without `https://`).

4. **Connect Claude.** In claude.ai, go to *Settings* → *Connectors* → *Add custom connector*. Name it "Family Time
   Box", set the URL to `https://mcp-<project number>.<region>.run.app/mcp`, and choose *Add*, then *Connect*. A sign-in page
   opens; sign in with your family Google account. The connector then works in claude.ai on the web, in the desktop
   app and on the phone. Each family member connects their own Claude the same way.

   On a phone the sign-in page ends with **Return to Claude**: tap it. The phone only hands the result to the
   Claude app on a tap, so an automatic redirect would leave the connection unfinished.

   Claude Code can use it too: `claude mcp add --transport http family-time-box-hosted https://mcp-692417611400.europe-west1.run.app/mcp`,
   then `/mcp` to sign in.

Opening the root address in a browser shows a short page with the connector URL.

### Cost and limits

- Up to 3 instances, 512 MiB each, 20 requests at a time per instance.
- It runs only when Claude calls it; the first call after a quiet spell takes a few seconds.
- Family use stays inside the free Cloud Functions allowance. Each request reads the token, the member record (cached)
  and the archive (cached for a minute per instance).
- Optional cleanup: in the Google Cloud console, *Firestore* → *Time-to-live*, add policies on the field `expiresAt` for
  `mcpTokens`, `mcpCodes` and `mcpAuthRequests`. Expired entries already stop working without it.

To turn it off, delete the function (`npx firebase functions:delete mcp --project family-time-box`) and remove
the connector in claude.ai.

## Data sources

- **Default: the hosted archive** (Firebase). The server uses the Firestore REST API with your own sign-in,
  so `firestore.rules` decide access, exactly as in the app. Reads are GET requests. A change of a photo is one commit of the named fields in the photo, its notes and its file details. It is refused when
  one of these records or the search data has changed since it was read, also one that is not written, and is then planned again. Changes of
  documents and tree suggestions name their fields too, and are refused when their record has changed.
  It never downloads the scene fingerprints. Face embeddings are dropped before anything reaches Claude.
- **A folder archive**, for offline use or testing: `--folder <path>` or `FTB_ARCHIVE_FOLDER`. This is the folder
  chosen in the app's folder storage mode, the one that holds `ancestry_db.json`.
  The local copy at `E:\Photos\images` has not been updated since the move to Firebase.

Data is cached for 60 seconds, so edits made in the app show up within a minute.

## Development

```powershell
npm run mcp:test    # vitest: queries, suggestion rules, Firestore reads/writes (against a fake Firestore), the server over MCP
npm run test:connector-remote   # the hosted connector end to end: OAuth and tools, on the Firestore and Auth emulators (needs Java)
npx playwright test tests/connector-suggestions.spec.mjs   # the app's review UI for captions and tree suggestions
npm run typecheck   # the app, the connector and functions/ (needs npm ci in functions/ as well)
npm run mcp:build   # bundles mcp/src (and the app utils it reuses) into mcp/dist/server.mjs
```

To inspect it interactively: `npx @modelcontextprotocol/inspector node mcp/dist/server.mjs --folder E:/Photos/images`.
