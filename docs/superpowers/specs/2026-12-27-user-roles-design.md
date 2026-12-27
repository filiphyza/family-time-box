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

- The cloud archive enforces this (Firestore and Storage rules); the screen only follows.
- New people start as Relative. Everyone who has access today becomes Editor; the owner is named once, by script.
- An archive kept in the browser or in a folder has no accounts: whoever opens it has all rights, as today.

## What people see

- **Relative:** no Edit switch, upload, selecting, review, jobs, AI settings or tree editing. "Suggest a correction" in the photo viewer, the document viewer and a person's details.
- **Suggesting:** choose what is wrong (photo: date, place, description, who is on it, something else; document: date, place, description, something else; person: name, birth, death, something else), enter the right value and optionally how you know. Suggestions may correct a recorded value, unlike the AI's. The relative sees their own waiting suggestions and can take them back.
- **Review:** waiting suggestions are listed with sender, the present value and the proposed one, and Confirm / Dismiss. Photos: in the existing review. Documents and people: in the editor and in the person's details, with a count on the page. "Something else" is a message, so its button is "Done". Nothing changes until someone confirms.
- **People** in Settings, owner only: name, address, role, last seen or "invited", Remove, and Invite. Inviting adds the person and shows a message with the site's address to copy; the app sends nothing itself.
- **Signing in:** Google as now, or "Email me a link". A link opened in another browser asks for the address again.
- Everything in English and Slovak.

## Approaches

- **Sign-in:** email link (**chosen**: any address, no password); passwords (forgotten, reset); one shared family link (forwarded to anyone, nobody can be removed alone).
- **Where suggestions live:** a collection of their own (**chosen**: relatives then need no right to write to photos, and a suggestion can differ from a recorded value); reusing the AI marks inside the photo records (needs write access to those records, and may only fill gaps).
- **Where roles live:** one record per person (**chosen**: "last seen", and changing one person cannot damage the list); a list in the present allowlist record; roles inside the sign-in token (needs a server function, and takes up to an hour to change).

## Builder's calls

- Only the script can make or remove an owner, so nobody can lock the owner out.
- Replacing a photo's original and removing document pages count as deleting: owner only. Removing an *enhanced* version stays with editors, since it can be made again.
- Editors can use the AI, so their browser still receives the keys. Relatives' browsers never do.
- Relatives do not receive face signatures.
- Through the Claude connector, a relative can only read, without internal notes.
- Server backups of the tree are out of scope: an editor who empties a person's details is not stopped, only one who removes people.

## Limits, accepted

- Someone without any email address cannot sign in.
- Relatives can keep copies, and a direct image link they saved still works after removal. A device used offline keeps what it last loaded.
- Relatives see all documents, including IDs. Internal notes are hidden on screen but are in the data their browser receives.
- On an iPhone, the emailed link opens in Safari, not in the app on the Home Screen; there the relative uses Safari, or Google.
