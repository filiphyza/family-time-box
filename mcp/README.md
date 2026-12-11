# Family Time Box MCP connector

A local [MCP](https://modelcontextprotocol.io) server that lets Claude **read** the family archive:
search photos, look at them, and explore people and the family tree. It cannot change anything.

## Set up

From the app folder (`ancestrylens-app`):

1. **Sign in once.** This builds the server and opens a page on `http://localhost:4180`. Sign in there
   with the Google account you use for Family Time Box:

   ```powershell
   npm run mcp:login
   ```

   It only saves the sign-in if that account can read the archive (it must be on the family allowlist).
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

| Tool | What it does |
|---|---|
| `archive_overview` | Totals, photos per decade, gaps (undated, no people, unnamed faces), top people, places and tags |
| `search_photos` | Words (accents ignored), person, tag, place, date range, gaps; paged |
| `get_photo` | Full metadata, confirmed vs unconfirmed AI suggestions, detected vs named faces |
| `view_photo` | Thumbnails (up to 8), or the restored or original scan (up to 2; over 3.75 MB falls back to the thumbnail) |
| `list_people` | Family tree people with relationships to the archive owner and photo counts, plus names tagged but not in the tree |
| `get_person` | Names, dates, places, parents, partners, siblings, children, photos; `relativeTo` gives how two people are related |
| `get_family_tree` | The tree as people and families, optionally only near one person |

## Data sources

- **Default: the hosted archive** (Firebase). The server uses the Firestore REST API with your own sign-in,
  so `firestore.rules` decide access, exactly as in the app. It only makes GET requests.
  It never downloads the scene fingerprints. Face embeddings are dropped before anything reaches Claude.
- **A folder archive**, for offline use or testing: `--folder <path>` or `FTB_ARCHIVE_FOLDER`. This is the folder
  chosen in the app's folder storage mode, the one that holds `ancestry_db.json`.
  The local copy at `E:\Photos\images` has not been updated since the move to Firebase.

Data is cached for 60 seconds, so edits made in the app show up within a minute.

## Development

```powershell
npm run mcp:test    # vitest: queries, Firestore decoding and auth, the server end to end over MCP
npm run mcp:build   # bundles mcp/src (and the app utils it reuses) into mcp/dist/server.mjs
```

To inspect it interactively: `npx @modelcontextprotocol/inspector node mcp/dist/server.mjs --folder E:/Photos/images`.
