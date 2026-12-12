# Family Time Box MCP connector

A local [MCP](https://modelcontextprotocol.io) server that lets Claude read the family archive
(search photos, look at them, explore people and the family tree) and **suggest** additions.
Suggestions never change family data. They wait for a person to confirm or dismiss them in the app.

## Set up

From the app folder (`ancestrylens-app`):

1. **Sign in once.** This builds the server and opens a page on `http://localhost:4180`. Sign in there
   with the Google account you use for Family Time Box:

   ```powershell
   npm run mcp:login
   ```

   It only saves the sign-in if that account can read the archive (it must be on the family allowlist).
   Suggestions are written as this account, so the family allowlist and Firestore rules apply to them.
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
| `search_photos` | Words (accents ignored), person, tag, place, date range, gaps; paged |
| `get_photo` | Full metadata, confirmed vs unconfirmed AI suggestions, detected vs named faces |
| `view_photo` | Thumbnails (up to 8), or the restored or original scan (up to 2; over 3.75 MB falls back to the thumbnail) |
| `list_people` | Family tree people with relationships to the archive owner and photo counts, plus names tagged but not in the tree |
| `get_person` | Names, dates, places, parents, partners, siblings, children, photos; `relativeTo` gives how two people are related |
| `get_family_tree` | The tree as people and families, optionally only near one person |
| `list_tree_suggestions` | Family-tree suggestions waiting for review |

### Suggesting

| Tool | What it does | Where the family reviews it |
|---|---|---|
| `suggest_photo_details` | Date, place and/or description (caption) for a photo | Photo editor: violet "AI suggested" box with Confirm |
| `suggest_face_name` | Who a face is (a detected face from `get_photo`, or x/y) | Photo editor: dashed name chip with Confirm, or × to remove |
| `suggest_relative` | Add a parent, spouse or child (new or existing person) | Family tree: **Suggestions** button → Confirm / Dismiss |
| `suggest_person_details` | Birth/death dates, places, maiden name, gender | Family tree: **Suggestions** button → Confirm / Dismiss |
| `withdraw_suggestion` | Takes back one of Claude's own pending suggestions | — |

### Uploading

| Tool | What it does |
|---|---|
| `upload_photos` | Adds local image files (absolute paths, up to 50 per call) to the hosted archive, exactly as the app's **Upload** button does |

It follows the app's upload (`utils/imageUpload.ts`; the shared, browser-free part is `utils/imageUploadCore.ts`):
- JPEG, PNG, GIF, WebP, BMP and AVIF are stored unchanged. A TIFF becomes a full-size JPEG (quality 95) of its first page, turned upright and placed on white, named `*.jpg`, and dated from its Windows comment when it has one.
- The image goes to `photos/<id>/original` in Storage, then the photo record is created with no description, place, people or tags. `automaticSuggestions: true` marks it like an upload in the app's Automatic mode.
- Faces, scene similarity and the thumbnail are made by the app the next time it is open, as for any upload.
- Like the app, it does not skip duplicates; a result flags `sameNameInArchive`. It only uploads to the hosted archive (not with `--folder`), with the signed-in family account, so the Storage rules (allowlist, images below 60 MB) apply.
- Difference: the connector encodes JPEGs with `jpeg-js` (no chroma subsampling), so converted TIFFs are about 1.8× larger than the same scan uploaded in the browser.

Safety rules, enforced by the connector:

- A suggestion only fills an empty field or replaces another unconfirmed suggestion. Anything the family entered
  or confirmed is never changed. A tree detail that differs from an existing one is refused.
- Photo suggestions use the app's existing AI markers (`aiMetadata`, `aiSuggested` face tags), with
  `suggestedBy: "Claude"` and an optional reason. Until confirmed they are not reported as facts, and they are not used as evidence.
- Tree suggestions are kept in their own record (Firestore `archive/treeSuggestions`), never inside the tree, so a tree save
  cannot lose them and they cannot be mistaken for family data. They are checked against the tree when made and again
  when confirmed. One that no longer fits is shown with the reason and can only be dismissed.
- Every write changes only its own fields, and only if the record has not changed since it was read; otherwise it reads again and
  re-checks. Before each write, the record as it was is appended to `%USERPROFILE%\.family-time-box-mcp\backups\<date>.jsonl`.
- `withdraw_suggestion` only removes Claude's own pending suggestions.
- Suggestions can only be saved to the hosted archive. With `--folder`, the suggestion tools refuse.

The app loads data when it opens, so reload it to see new suggestions. A tab that was opened before a photo
suggestion arrived still has the old copy of that photo. Editing the same photo there saves that copy and drops
the suggestion (nothing confirmed is lost). Suggested captions and the tree's Suggestions
button need an app build that includes them. The older live site shows a suggested caption as ordinary text.

## Data sources

- **Default: the hosted archive** (Firebase). The server uses the Firestore REST API with your own sign-in,
  so `firestore.rules` decide access, exactly as in the app. Reads are GET requests. Suggestions are conditional PATCHes of named fields.
  It never downloads the scene fingerprints. Face embeddings are dropped before anything reaches Claude.
- **A folder archive**, for offline use or testing: `--folder <path>` or `FTB_ARCHIVE_FOLDER`. This is the folder
  chosen in the app's folder storage mode, the one that holds `ancestry_db.json`.
  The local copy at `E:\Photos\images` has not been updated since the move to Firebase.

Data is cached for 60 seconds, so edits made in the app show up within a minute.

## Development

```powershell
npm run mcp:test    # vitest: queries, suggestion rules, Firestore reads/writes (against a fake Firestore), the server over MCP
npx playwright test tests/connector-suggestions.spec.mjs   # the app's review UI for captions and tree suggestions
npm run mcp:build   # bundles mcp/src (and the app utils it reuses) into mcp/dist/server.mjs
```

To inspect it interactively: `npx @modelcontextprotocol/inspector node mcp/dist/server.mjs --folder E:/Photos/images`.
