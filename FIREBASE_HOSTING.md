# Private family archive on Firebase

The app stays on GitHub Pages (https://filiphyza.github.io/family-time-box/). Photos, the family tree
and the computed face/scene data live in your own Firebase project. Only people whom the owner
gave access can see them, each with a role (see *Who may do what*). They sign in with Google or with a link sent
to their email address. Everyone else sees a sign-in screen, and after signing in, that they have no access.

| Piece | Where | Who can see it |
| --- | --- | --- |
| App code | GitHub (public) | Anyone (contains no photos and no secrets) |
| Photo records, family tree | Firestore `photos/*`, `archive/familyTree` | People with access (`firebase/firestore.rules`) |
| Search data (face signatures, scene fingerprints) | Firestore `photoIndexes/*`, one per photo | Editors and the owner (`firebase/firestore.rules`) |
| Documents (letters, IDs, magazines…) | Firestore `documents/*` | People with access (`firebase/firestore.rules`) |
| Image files | Cloud Storage `photos/<id>/…`, `documents/<id>/…` | People with access (`firebase/storage.rules`) |
| Internal notes | Firestore `photoNotes/*` and `documentNotes/*`, under the id of the photo or document | Editors and the owner |
| File details ([FILE_DETAILS.md](FILE_DETAILS.md)) | Firestore `photoFiles/*`, under the id of the photo | Editors and the owner |
| People with access | Firestore `members/<email>` | The owner; everyone else only their own record |
| Corrections suggested by relatives | Firestore `suggestions/*` | Editors and the owner; relatives only their own |
| Change history | Firestore `history/*`, written only by the server | The owner; editors without changes to people and settings |
| Gemini key | Each person's browser (Settings > General) | Only that person |

Expected cost for this archive (about 0.7 GB of images, 21 MB of records, a few family members): **€0/month**,
within Firebase's free allowance. You need the Blaze (pay-as-you-go) plan, because new projects require it
for Cloud Storage. Set a budget alert.

## One-time setup (about 20 minutes)

1. **Create the project.** Go to https://console.firebase.google.com → *Add project* (Google Analytics is not needed).
   Upgrade to **Blaze**. In Google Cloud Billing → *Budgets & alerts*, create a €1 budget with email alerts.
2. **Firestore.** *Build → Firestore Database → Create database*, production mode, location `eur3` or `us-central1`.
3. **Storage.** *Build → Storage → Get started*, production mode. Pick **`us-central1`, `us-east1` or `us-west1`**:
   the no-cost 5 GB applies only there.
4. **Signing in.** *Build → Authentication → Get started → Sign-in method → Google → Enable*. For people without a
   Google account also *Email/Password → Enable*, and under it *Email link (passwordless sign-in) → Enable*.
   Then go to *Authentication → Settings → Authorized domains → Add domain*: `filiphyza.github.io`.
5. **Web app config.** *Project settings → General → Your apps → Web (`</>`)*, register "Family Time Box"
   (Firebase Hosting is not needed). Copy the `firebaseConfig` object as JSON on one line, for example
   `{"apiKey":"…","authDomain":"….firebaseapp.com","projectId":"…","storageBucket":"….firebasestorage.app","messagingSenderId":"…","appId":"…"}`.
   On GitHub, go to *Repository → Settings → Secrets and variables → Actions → Variables → New repository variable*,
   name it `FIREBASE_CONFIG` and paste the JSON as its value. Or run:
   ```powershell
   & "C:\Program Files\GitHub CLI\gh.exe" variable set FIREBASE_CONFIG --repo filiphyza/family-time-box --body '<json>'
   ```
6. **Deploy the security rules** (from `E:\Photos\ancestrylens-app`):
   ```powershell
   npx firebase-tools login
   npx firebase-tools deploy --only firestore,storage --project <projectId>
   ```
   `firestore` stands for the rules and the indexes that the history needs. Confirm when the CLI asks to let Storage
   rules read Firestore (that is where the roles are).
7. **Upload the archive and name the owner.** In *Project settings → Service accounts → Generate new private key*,
   save the key **outside the repo** (for example `E:\keys\family-time-box-sa.json`). Run a dry run first, then the real upload:
   ```powershell
   node scripts/upload-archive-to-firebase.mjs --key E:\keys\family-time-box-sa.json
   ```
   ```powershell
   node scripts/upload-archive-to-firebase.mjs --key E:\keys\family-time-box-sa.json --apply
   ```
   The script also configures bucket CORS, so the site can load images for face and scene analysis.
   It is safe to re-run, but it overwrites photo records with the folder's values, so finish it before people start editing online.
   Then make yourself the owner. You become the person the tree starts from; to be someone else, see `--links` in the script:
   ```powershell
   node scripts/set-members.mjs --key E:\keys\family-time-box-sa.json --owner you@example.com
   ```
   ```powershell
   node scripts/set-members.mjs --key E:\keys\family-time-box-sa.json --owner you@example.com --apply
   ```
   The change history needs the functions ([functions/README.md](functions/README.md)). Once they are deployed, note how everything is now:
   ```powershell
   node scripts/start-history.mjs --key E:\keys\family-time-box-sa.json --apply
   ```
8. **Redeploy the site.** Push to `main`, or re-run the *Deploy to GitHub Pages* workflow. The hosted app now opens in
   cloud mode and asks visitors to sign in.

## Moving to rodina.filiphyza.eu

The site stays on GitHub Pages; only its address changes. Do the steps in this order:

1. Merge the change that takes the base path from the Pages settings (`actions/configure-pages`). The site stays where it is.
2. Firebase console → *Authentication → Settings → Authorized domains → Add domain*: `rodina.filiphyza.eu`.
   Keep `filiphyza.github.io`.
3. Allow the address to read images (bucket CORS):
   ```powershell
   node scripts/allow-site-origin.mjs --key E:\keys\family-time-box-sa.json --origin https://rodina.filiphyza.eu --apply
   ```
4. GitHub → *Repository → Settings → Pages → Custom domain*: `rodina.filiphyza.eu`. Do this before the DNS record,
   so that nobody else can claim the address. From here until step 6 the site may be unavailable.
5. Webglobe → DNS of `filiphyza.eu`: add `rodina` as `CNAME` to `filiphyza.github.io` (without the repository name),
   and remove any A or AAAA record for `rodina`.
6. GitHub → *Actions → Deploy to GitHub Pages → Run workflow*. The site is then built for `/` instead of `/family-time-box/`.
7. When GitHub offers it (up to 24 hours), switch on *Settings → Pages → Enforce HTTPS*. Only then sign in or invite people.
8. GoDaddy → forwarding of the subdomain `rodina` of `filiphyza.com`: permanent (301) to `https://rodina.filiphyza.eu`.

Browsers keep sign-ins, settings and personal AI keys per address, so everyone signs in again and enters their keys again.
To go back, clear the custom domain and run the workflow again.

## Day to day

- **Give someone access:** *Settings → People*: their email address, who they are in the family tree, and what they may
  do. Someone who is not in the tree has to be added there first. The app sends no invitation: give them the address of
  the site. They sign in with Google if the address is a Google account, or have a link sent to it.
- **Change a role, or take access away:** in the same place. It takes effect with their next request.
- **See who changed what:** *History* in the editor of a photo or document and in the details of a person, and
  *Settings → Change history* for everything, also what was deleted.
- **AI restoration and captions:** each person pastes their own free key from https://aistudio.google.com/apikey into
  *Settings → General*.
- **Local development** still works with the folder or browser storage. To use the cloud archive locally, put
  `VITE_FIREBASE_CONFIG=<json>` in `.env.local` and sign in. `127.0.0.1` and `localhost` must be authorized domains;
  `localhost` is by default.

## Who may do what

| | Relative | Editor | Owner |
| --- | --- | --- | --- |
| Look at photos, documents and the tree | yes | yes | yes |
| Suggest corrections | yes | (changes them directly) | (changes them directly) |
| Upload, edit, confirm or dismiss suggestions | no | yes | yes |
| Delete, replace or rotate an original, remove pages of a document or move them to another | no | no | yes |
| Give access, change shared AI keys | no | no | yes |

`firebase/firestore.rules` and `storage.rules` enforce this, whatever the app shows, and the Claude connector keeps to
the same. Only `scripts/set-members.mjs` makes an owner. Everyone with access is linked to a person of the tree and
sees the tree from there; that person cannot be deleted from the tree while they have access.

## Change history

Every save names who made it, and a function writes what changed (`functions/src/history.ts`). Nobody can change or
delete an entry from the app. Every night a check adds what a function may have missed, marked as noticed later.
Entries hold values from before and after, but never an AI key, and no images: those of a deleted photo are gone.
There is no undo button; the earlier values can be read and entered again.

## From the allowlist to roles (December 2026)

Archives from before this change have one list of addresses, `access/allowlist`. Do these steps once, in this order,
or people lose access in between:

1. Enable *Authentication → Sign-in method → Email/Password* and *Email link*.
2. Give everyone on the list a role. A dry run names those who have no person yet; who they are goes into a file
   **outside the repo** (`{ "mum@example.com": "<id of the person>" }`). Everyone but the owner becomes an editor.
   ```powershell
   node scripts/set-members.mjs --key E:\keys\family-time-box-sa.json --owner you@example.com --links E:\keys\links.json
   ```
   ```powershell
   node scripts/set-members.mjs --key E:\keys\family-time-box-sa.json --owner you@example.com --links E:\keys\links.json --apply
   ```
3. Deploy the functions. The CLI asks to confirm that failed runs of the history functions are repeated.
   ```powershell
   npx firebase-tools deploy --only functions --project <projectId>
   ```
4. Begin the history, first as a dry run. Until this is done, the nightly check adds nothing:
   ```powershell
   node scripts/start-history.mjs --key E:\keys\family-time-box-sa.json
   ```
   ```powershell
   node scripts/start-history.mjs --key E:\keys\family-time-box-sa.json --apply
   ```
5. Deploy the rules and indexes at a quiet hour. From here on, a page opened earlier cannot save, and edits it still
   holds back because it was offline are refused: ask everyone first to open the app once with a connection.
   ```powershell
   npx firebase-tools deploy --only firestore,storage --project <projectId>
   ```
6. Deploy the site at once (merge to `main`). Open pages have to be reloaded, and a connector installed on a computer
   has to be rebuilt (`npm run mcp:build`), as its saves have to be signed too.

To go back, deploy the rules and the site from before. The old list was not changed, and the history stays.

## Limits worth knowing

- Image links saved in the records are Firebase download URLs with an unguessable token. Only people with access can
  read the records that contain them, but anyone who is given such a link can open that one image. This is standard for
  Firebase apps; don't paste image links publicly.
- Each app start reads every photo record (about 21 MB with the face and scene data). That is well within the free
  allowance for family use.
- The service-account key gives full control of the project. Keep it private and delete it in the console after the upload.

- The built site has a content security policy (`vite.csp.ts`): the browser refuses scripts and connections to
  services that are not listed there. When the app starts to use another service, add it, and check with
  `npm run test:csp`. A Firebase project entered in Settings must use its default sign-in domain
  (`….firebaseapp.com` or `….web.app`); a custom `authDomain` works only in the `FIREBASE_CONFIG` of the build.

## Optional: analyse photos on the server

By default, face signatures, scene fingerprints and automatic suggestions are computed in the browser while the app is open.
To have them computed on Google's servers as soon as a photo is added (and nightly for anything missed), deploy the
photo-analysis function: see [functions/README.md](functions/README.md).

## Search data in its own collection (December 2026)

Face signatures and scene fingerprints used to be stored inside each photo record, so opening the app downloaded
about 60 KB per photo (roughly 68 MB for the whole archive) before the gallery could appear. They now live in
`photoIndexes/<photo id>`. The gallery loads only the photo records, and the app fetches the search data in the
background. A device that has opened the app before keeps that data in its browser and downloads only what has
changed since its last visit, 100 records at a time, so that a weak connection can go on where it was cut off. The
background jobs wait until all of it is there; without it they would do everything again.

This data does not go through the Firestore client that reads everything else (`services/searchData.ts`). That client goes
through its whole cache for every question. With tens of megabytes in it, a phone took longer than the 10 seconds after
which the client reports that the server cannot be reached.

To move an archive created before this change, do these steps once, in this order:

1. Deploy the new rules and functions. Without the new rules the app cannot read `photoIndexes`. The old analysis
   function would take each photo emptied by step 2 for a new photo and analyse it again.
   ```powershell
   npx firebase-tools deploy --only firestore:rules,functions --project <projectId>
   ```
2. Move the data (dry run first, then with `--apply`). It is safe to re-run.
   ```powershell
   node scripts/migrate-photo-indexes.mjs --key E:\keys\family-time-box-sa.json
   node scripts/migrate-photo-indexes.mjs --key E:\keys\family-time-box-sa.json --apply
   ```
3. Deploy the site (merge to `main`).

The app, the analysis function and the connector all read search data still inside a photo record while that photo
has no `photoIndexes` record, so nothing breaks before or during the move.

## Internal notes in their own records (December 2026)

Relatives can read every photo and document record, and a rule cannot hide one field of it. So the internal notes are
in records of their own, which only editors may read. An archive from before still has them in the photos and documents.
Do these steps once, in this order:

1. Deploy the rules: `npx firebase deploy --only firestore:rules --project <projectId>`. The new app cannot open the
   archive without them. An older app that is still open can no longer save notes until it is reloaded.
2. Deploy the functions, or the history will call every move a change and the connector will miss the moved notes.
3. Publish the app. It reads notes in both places.
4. Move the notes: `node scripts/move-notes.mjs --key <service-account.json>` counts them, with `--apply` it moves them.
   It first saves a copy of all of them next to the key. Until this is done, relatives still receive the old ones.

## Documents section

Documents need the current rules: until they are published, the Documents page says that the cloud archive does
not allow documents yet, and everything else works as before. Publish them before (or right after) deploying the site:

```powershell
npx firebase-tools deploy --only firestore:rules,storage --project <projectId>
```
