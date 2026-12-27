# Sharing the Time Box with the wider family

**Why:** relatives should enjoy the archive and help with names and dates, but must not be able to delete anything or change what is recorded. Some have no Google account.

**Today:** everyone on the guest list can do everything, including deleting. The Edit switch only changes the screen. The paid AI keys are readable by every guest. The Claude connector uses the same list. Guests are added by hand in the Firebase console.

## Roles

| | Relative | Editor | Owner |
|---|---|---|---|
| Browse photos, tree, documents | yes | yes | yes |
| Suggest a correction | yes | yes | yes |
| Add and edit; confirm or dismiss suggestions | – | yes | yes |
| Delete photos, documents, people | – | – | yes |
| Manage people and AI keys | – | – | yes |
| See the change history | – | yes | yes, also of people and settings |

- The cloud archive enforces this (Firestore and Storage rules); the screen only follows.
- New people start as Relative. Everyone who has access today becomes Editor; the owner is named once, by script.
- An archive kept in the browser or in a folder has no accounts: whoever opens it has all rights, as today.

## What people see

- **Relative:** no Edit switch, upload, selecting, review, jobs, AI settings or tree editing. "Suggest a correction" in the photo viewer, the document viewer and a person's details.
- **Suggesting:** choose what is wrong (photo: date, place, description, who is on it, something else; document: date, place, description, something else; person: name, birth, death, something else), enter the right value and optionally how you know. Suggestions may correct a recorded value, unlike the AI's. The relative sees their own waiting suggestions and can take them back.
- **Review:** waiting suggestions are listed with sender, the present value and the proposed one, and Confirm / Dismiss. Photos: in the existing review. Documents and people: in the editor and in the person's details, with a count on the page. "Something else" is a message, so its button is "Done". Nothing changes until someone confirms.
- **People** in Settings, owner only: person in the tree, address, role, last seen or "invited", Remove, and Invite. Inviting asks for the person in the tree and the address, adds them and shows a message with the site's address to copy; the app sends nothing itself.
- **Signing in:** Google as now, or "Email me a link". A link opened in another browser asks for the address again.
- Everything in English and Slovak.

## Everyone is someone in the tree

Added at the owner's request: each person with access is linked to one person in the family tree.

- The link is required: nobody can be invited without it. The owner picks from the people already in the tree; someone missing is added to the tree first.
- Only the owner can set or change it, also for others' accounts; nobody can change their own.
- The person's name comes from the tree, so members have no separate name. The People page, suggestions and the history show it, with the years as everywhere else.
- The tree is seen from the linked person: they are "You", titles such as "Grandfather" are theirs, the tree and the fan open on them, and the People filter's sides ("my mother's side") are theirs. This is only a view: the starting person stored in the tree does not change.
- A linked person cannot be deleted from the tree until the owner links the account to someone else or removes it.

## Change history

Added at the owner's request: a reliable history for everything that can be changed, before others start editing.

- **What it covers:** photos, documents, people and family links in the tree, the AI's tree suggestions, relatives' suggestions, members and roles, and shared settings. Creating, changing and deleting. AI keys: only that a key changed, never the key. Left out, because they are computed and not entered: previews, face signatures, scene fingerprints.
- **An entry says** when, who, through what (app, Claude, automatic), and each field's old and new value. It also keeps a full copy of the record's details after the change. A confirmed suggestion shows who suggested it and who confirmed it.
- **Reliable means:**
  - The server writes it, not the browser. Nobody can write, change or delete entries from the app, not even the owner.
  - Who made a change is proven: the rules refuse a save that is not signed with the address of the person signed in.
  - A nightly check compares every record with its last entry and adds what is missing.
  - A first entry for every record keeps how it was when the history began.
- **Where:** "History" at a photo, a document and a person; and "Change history" in Settings for everything, also deleted things, filtered by who and by kind.
- Entries are kept for good. Archives in a browser or folder have no history, as they have no accounts.

## Approaches

- **Sign-in:** email link (**chosen**: any address, no password); passwords (forgotten, reset); one shared family link (forwarded to anyone, nobody can be removed alone).
- **Where suggestions live:** a collection of their own (**chosen**: relatives then need no right to write to photos, and a suggestion can differ from a recorded value); reusing the AI marks inside the photo records (needs write access to those records, and may only fill gaps).
- **Where roles live:** one record per person (**chosen**: "last seen", and changing one person cannot damage the list); a list in the present allowlist record; roles inside the sign-in token (needs a server function, and takes up to an hour to change).

- **What links an account to the tree:** the tree person's id on the member record (**chosen**: survives renaming, tells namesakes apart, and only the owner can write it); the name (breaks when someone is renamed, unclear for namesakes); the address on the tree person (every relative would see everyone's address, and editors could change it).
- **How history is recorded:** by the server after each save, with signed saves and a nightly check (**chosen**: covers the app, Claude and scripts, and nothing in the app can skip it); by the browser in the same save, enforced by the rules (cannot be skipped either, but renaming a person changes hundreds of photos at once, more than the rules can check); Google's own point-in-time recovery (7 days, and does not say who).

## Builder's calls

- Only the script can make or remove an owner, so nobody can lock the owner out.
- Replacing a photo's original and removing document pages count as deleting: owner only. Removing an *enhanced* version stays with editors, since it can be made again.
- Editors can use the AI, so their browser still receives the keys. Relatives' browsers never do.
- Relatives do not receive face signatures.
- The link gives no extra rights: a relative suggests corrections to their own details too.
- One person may have two addresses, each its own record. The People page says so, but allows it.
- The owner's own link is set by the script, like the owner's role.
- If a linked person is missing from the tree all the same, the tree is shown from its starting person, and the People page asks the owner to choose again.
- Through the Claude connector, titles stay those of the archive owner, as they are labelled now.
- History shows old values but has no "put back" button yet. The full copies make one possible later.
- Handled suggestions are kept with their outcome, so the relative can see whether theirs was used.
- Through the Claude connector, a relative can only read, without internal notes.
- Server backups of the tree are out of scope: an editor who empties a person's details is not stopped, only one who removes people.

## Limits, accepted

- Someone without any email address cannot sign in.
- Someone who is not in the tree, such as a family friend, cannot be given access.
- The rules can require a link, but cannot look inside the tree. That the person exists is checked by the app and the script.
- Relatives can keep copies, and a direct image link they saved still works after removal. A device used offline keeps what it last loaded.
- Relatives see all documents, including IDs. Internal notes are hidden on screen but are in the data their browser receives.
- An entry appears a few seconds after the change. If Google fails to deliver a change for a whole day, the nightly check records it; several such changes to one record are then one entry.
- The history of a deleted photo keeps its details, not its image files. Those are gone when the owner deletes it.
- On an iPhone, the emailed link opens in Safari, not in the app on the Home Screen; there the relative uses Safari, or Google.
