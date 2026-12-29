# An address for every part of the app

**Why:** the app had one address. A reload went back to Photos, Back left the app from the editor, a document or a person, and nobody could send a relative a link to one photo.

**Addresses** (query parameters, relative to the app's own address)

| Address | Opens |
|---|---|
| `?page=photos` / `documents` / `tree` / `upload` | the page; `&edit` on photos and documents: edit mode |
| `?page=documents&add` | adding a document |
| `?photo=ID` | photo viewer; `&edit` editor, `&play` slideshow, `&review` review |
| `?series=ID` | an open series, also with "Group photo series" off; `&photo=ID` a photo in it |
| `?document=ID&p=3` | a document at its third page; `&edit` editor |
| `?person=ID` | a person's details in the tree; `&edit` their form |
| `&chart=tree` / `fan` | on the tree; without it the reader's own last choice |
| `&settings=general` / `people` / `history` / `storage` | Settings over the page |
| `&q=text&people=…&places=…&from=1950&to=1960` | search and filters of the photos or documents page |
| `?page=photos&uploaded=FROM-TO` | the photos of one upload: the times the first and the last were saved. The app opens this after an upload; searching or filtering leaves it |
| `?page=photos&duplicates` | comparing the likely duplicates, over the gallery; for editors and the owner, a relative sees the gallery |

**Filter ids** (the user: option ids instead of values)
- A person in the family tree: their tree id. Anyone else: `~` + a code made from the name.
- A family group: `@key.ID`, the group as seen from person ID, so that "Mother's family" means the same people to everybody.
- A place: a code made from its name (places have no id of their own; renaming a place breaks the link).
- The search text has no id and is written as it is.

**Rules**
- `&edit`, `upload`, `add` and `review` do nothing for someone who may not edit. An address without `&edit` opens as view. The bare address works as before: editors start in edit mode.
- Opening something adds a Back step. The next photo, another person, view/edit, the page of a document, search and filters only change the address. Closing goes back when the page beneath is the step before (or lies under steps of what was opened on it); never over another page.
- Back closes an open modal dialog first. It asks before it drops a changed person form or changed settings.
- An address waits for the archive, also through sign-in with Google or with a link from an email in the same browser. What is searched, filtered or switched meanwhile counts over the link. Signing out clears the address and everything it is made from: the next person starts on the first page.
- Something that is not in the archive, or a filter that no longer exists: a message, never a silently different page.
- Filters that need a family tree or documents that could not be loaded: a message, and the address stays, so that a reload tries again.
- Page tabs, photos, series and documents are real links (Ctrl + click, "Copy link").

**Approaches**
- Paths (`/photos/ID`): nicer, but GitHub Pages answers them with 404 and a workaround page.
- `#` addresses: work, but sign-in links already use the query.
- Query parameters. **Chosen by the user.** No router library: the first download is within a few KB of its limit.

**Not included:** sort order (a choice of the device), scroll position, position and zoom of the tree.
