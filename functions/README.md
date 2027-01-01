# Photo analysis on the server (Cloud Function)

Face signatures, scene fingerprints and automatic suggestions are normally computed by the app, in the browser
of whichever device has it open. With this function deployed to your Firebase project, they are also computed
on Google's servers, so new photos are analysed even when nobody has the app open.

- **`analyzeNewPhoto`**: runs when a photo record is added or changed, and computes whatever is missing:
  face signatures, the scene fingerprint, then pending automatic suggestions. A photo takes about 1–2 s, plus
  10–20 s when the function has been idle.
- **`analyzeArchive`**: runs daily at 03:17 (Bratislava time). It catches up on photos that were missed or
  failed, and analyses the archive from before the function existed.

The function runs **the app's own analysis code** (`services/faceRecognition.ts`, `services/sceneEmbedding.ts`
and their workers) in headless Chromium. The results are identical to the app's, so photos analysed on the
server and in the browser can be compared with each other. The app keeps running its jobs as before. It only
finds less to do.

It writes the same fields the app writes:

- `faceRecognition` and `similarityIndex`, in the photo's record in `photoIndexes` (see "Search data in its own
  collection" in `FIREBASE_HOSTING.md`)
- for automatic suggestions: `faceTags`, `people`, `dateOfPhoto`, `location`, `aiMetadata`, `autoSuggestions`.
  Faces are left alone while the name in the photo's file waits for the app (`autoSuggestions.file`)

If the original cannot be read or analysed, it records `serverAnalysis` (the error and the number of attempts).
After 3 failed attempts on the same original, it leaves the photo to the app.

Eight small functions (`historyOfPhotos`, `historyOfDocuments`, `historyOfPhotoNotes`, `historyOfDocumentNotes`, `historyOfPhotoFiles`, `historyOfArchive`,
`historyOfMembers`, `historyOfSuggestions`) write the change history whenever something is saved, and `checkHistory` adds what they missed,
daily at 02:41. `renewImageLinks` gives every image a new link when someone is removed, so that links they copied
stop working (pages that are open need a reload). `cleanUpImages` deletes files that no photo or document has used for a
week, daily at 04:23; `node scripts/unused-files.mjs --key <service-account.json> --bucket <storageBucket>` lists them. For the history, see "Change history" in `FIREBASE_HOSTING.md`; the archive has no history without them.

The same codebase also contains `mcp`, the hosted connector for Claude. Its setup is in `mcp/README.md` ("Hosted
connector"). Deploying everything also deploys it; once its sign-in is set up, deploy it on its own with `--only functions:analysis:mcp`.

**Joining photos.** `copyScan` copies a scan into the folder of another photo when an editor or the owner makes one photo of two, so
the device does not download and upload it again. Without this function the app copies through the device. The app looks for it in the
region of its build variable `VITE_FUNCTIONS_REGION` (for GitHub Pages: the repository variable `FUNCTIONS_REGION`, `europe-west1` if it is
not set), which must be the same as `ANALYSIS_REGION`. To deploy it on its own: `--only functions:analysis:copyScan`.

## Deploy (about 15 minutes, once)

Run these from the app folder (`E:\Photos\ancestrylens-app`) after `npm install`. Installing also prepares the
model files the function needs.

1. **Find your Firestore region.** Go to the Firebase console → *Firestore Database*; the location is shown at
   the top. The function must run in the matching region:

   | Firestore location | `ANALYSIS_REGION` |
   |---|---|
   | `nam5` (United States) or `us-central1` | `us-central1` (the default, nothing to do) |
   | `eur3` (Europe) | `europe-west1` |
   | any single region, e.g. `europe-west3` | the same name |

   If it isn't `us-central1`, create `functions\.env` containing one line, for example:

   ```
   ANALYSIS_REGION=europe-west1
   ```

2. **Deploy.** The build runs first, automatically:

   ```powershell
   npx firebase-tools login
   npx firebase-tools deploy --only functions --project <projectId>
   ```

   On the first deploy, Firebase turns on the Google Cloud services it needs: Cloud Functions, Cloud Build,
   Artifact Registry, Eventarc, Cloud Run, Cloud Scheduler and Pub/Sub. If it asks about a cleanup policy for
   container images, accept it with 1 day. If the first deploy fails with a permissions error about Eventarc,
   wait 5 minutes and run the same command again; new projects take a moment to grant it access.

3. **Analyse the existing archive now** instead of waiting for the night: in the Google Cloud console, open
   *Cloud Scheduler*, then the job `firebase-schedule-analyzeArchive-<region>` → *Force run*. Each run works
   for up to 25 minutes, and the next night continues where it stopped.

After a change to the app's analysis code, deploy again so the server keeps matching the app.

## Cost

There's one function instance per photo at a time (up to 3 in parallel), with 1 vCPU and 2 GiB. A photo uses
roughly 2–5 vCPU-seconds, so even analysing the whole archive stays far inside Cloud Functions' monthly free
allowance (180,000 vCPU-seconds). Each run also reads the photo records:

- one daily read of the archive
- the whole archive once per run while uploads with automatic suggestions are waiting

Container images in Artifact Registry may cost a few cents a month above the free 0.5 GB. Keep the budget alert
from FIREBASE_HOSTING.md.

## Check, test, turn off

- **Logs:** Firebase console → *Functions* → *Logs* ("Analysed photo …", "Daily analysis: …").
- **Test locally** (needs Java and the Firebase CLI): `npm run test:functions`. It runs both functions against
  the Firestore and Functions emulators with a public test portrait.
  `npm run test:history-triggers` does the same for the change history alone and also runs in CI.
- **Turn off:** `npx firebase-tools functions:delete analyzeNewPhoto analyzeArchive --project <projectId>`.
  The app keeps analysing in the browser as before.
