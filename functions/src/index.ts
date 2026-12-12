// Family Time Box photo analysis on the server: face signatures, scene fingerprints and automatic
// suggestions are computed when a photo is added or changed, and caught up daily, without the app open.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onRequest } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { createRemoteApp } from '../../mcp/src/remote/app';
import { analyzePhoto, applyPendingSuggestions, pendingPhotoIds, worthARun } from './archive';
import { analyzeImage } from './browser';

initializeApp();
const db = getFirestore();

// Run next to the Firestore database: us-central1 for nam5/us-central1, europe-west1 for eur3 (set in functions/.env).
const region = process.env.ANALYSIS_REGION || 'us-central1';
const machine = { region, memory: '2GiB' as const, cpu: 1, concurrency: 1 };

export const analyzeNewPhoto = onDocumentWritten({ ...machine, document: 'photos/{photoId}', timeoutSeconds: 300, maxInstances: 3, retry: false }, async event => {
  if (!event.data?.after.exists) return;
  // Metadata edits to an analysed photo (and this function's own writes once it is done) need no run.
  if (!worthARun({ id: event.params.photoId, ...event.data.after.data() } as Parameters<typeof worthARun>[0])) return;
  const id = event.params.photoId;
  const outcome = await analyzePhoto(db, id, analyzeImage);
  if (outcome === 'analyzed') console.log(`Analysed photo ${id}.`);
  const applied = await applyPendingSuggestions(db);
  if (applied) console.log(`Applied automatic suggestions to ${applied} photo(s).`);
});

// Daily catch-up: photos that arrived while the function was busy or failed, and the archive from before this existed.
export const analyzeArchive = onSchedule({ ...machine, schedule: 'every day 03:17', timeZone: 'Europe/Bratislava', timeoutSeconds: 1800, maxInstances: 1, retryCount: 0 }, async () => {
  const deadline = Date.now() + 1500_000;
  const ids = await pendingPhotoIds(db);
  let analysed = 0;
  for (const id of ids) {
    if (Date.now() > deadline) break;
    if (await analyzePhoto(db, id, analyzeImage) === 'analyzed') analysed++;
  }
  const applied = await applyPendingSuggestions(db);
  console.log(`Daily analysis: ${analysed} of ${ids.length} waiting photo(s) analysed; suggestions applied to ${applied}.`);
});

// The Family Time Box connector for Claude (claude.ai custom connector), with OAuth sign-in through
// Google and the family allowlist. See mcp/README.md, "Hosted connector". Its address is the
// function's run.app URL plus /mcp; discovery documents live at the root of that address.
const connectorApps = new Map<string, ReturnType<typeof createRemoteApp>>();
const connectorFor = (base: string) => {
  let app = connectorApps.get(base);
  if (!app) {
    const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
    const apiKey = process.env.MCP_WEB_API_KEY || '';
    if (!apiKey) throw new Error('Set MCP_WEB_API_KEY in functions/.env (the apiKey of the app\'s Firebase web config).');
    app = createRemoteApp({
      // functions/ has its own (newer) firebase-admin; the connector's types come from the app's copy.
      db: db as unknown as Parameters<typeof createRemoteApp>[0]['db'], auth: getAuth() as unknown as Parameters<typeof createRemoteApp>[0]['auth'], baseUrl: new URL(base),
      webConfig: { apiKey, projectId, authDomain: process.env.MCP_AUTH_DOMAIN || `${projectId}.firebaseapp.com` },
      ...(process.env.MCP_REDIRECT_HOSTS ? { redirectHosts: process.env.MCP_REDIRECT_HOSTS.split(',').map(host => host.trim()).filter(Boolean) } : {}),
    });
    connectorApps.set(base, app);
  }
  return app;
};

export const mcp = onRequest({ region, memory: '512MiB', cpu: 1, concurrency: 20, timeoutSeconds: 120, maxInstances: 3, invoker: 'public' }, (req, res) => {
  try {
    // OAuth endpoints sit at the root of the address, so only an origin works (the run.app address does).
    // MCP_PUBLIC_URL pins it (e.g. a custom domain); otherwise it is the host this request came in on.
    const origin = process.env.MCP_PUBLIC_URL ? new URL(process.env.MCP_PUBLIC_URL).origin : `https://${req.get('x-forwarded-host') || req.get('host')}`;
    connectorFor(`${origin}/`)(req, res);
  } catch (error) {
    console.error('Connector setup failed', error);
    res.status(500).send('The connector is not configured. See the function logs.');
  }
});
