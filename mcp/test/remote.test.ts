// End-to-end test of the hosted connector against the Firestore and Auth emulators:
//   npm run test:connector-remote
// The endpoint runs in this process on a local port; Claude's side is played by the MCP SDK's
// own OAuth client (dynamic registration, PKCE, token refresh), as claude.ai would do it.
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { FirestoreSource, type IdTokenProvider } from '../src/firestoreSource';
import { createRemoteApp } from '../src/remote/app';
import { AdminSource } from '../src/remote/adminSource';
import { COLLECTIONS, LIFETIME } from '../src/remote/oauth';
import { planEditSeries, planPutInSeries } from '../src/series';
import { rawPhotos, tree } from './fixtures';

// Runs under emulators:exec (npm run test:connector-remote); skipped in the plain unit run.
const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const MEMBER = 'member@example.com';
const STRANGER = 'stranger@example.com';
const member = (role: string) => ({ role, personId: 'p1', addedAt: 1 });
const CALLBACK = 'http://localhost:33418/callback';

let adminApp: App;
let db: Firestore;
let server: http.Server;
let base: string;
let clock = Date.now();

/** Plays Claude's side of OAuth; the "browser" part is done by the test. */
class TestClientProvider implements OAuthClientProvider {
  info?: any; saved?: any; verifier = ''; authorizationUrl?: URL;
  constructor(readonly redirectUris = [CALLBACK]) {}
  get redirectUrl() { return this.redirectUris[0]; }
  get clientMetadata() { return { client_name: 'Claude <test>', redirect_uris: this.redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; }
  clientInformation() { return this.info; }
  saveClientInformation(info: any) { this.info = info; }
  tokens() { return this.saved; }
  saveTokens(tokens: any) { this.saved = tokens; }
  redirectToAuthorization(url: URL) { this.authorizationUrl = url; }
  saveCodeVerifier(verifier: string) { this.verifier = verifier; }
  codeVerifier() { return this.verifier; }
  state() { return `state-${Math.random().toString(36).slice(2)}`; }
}

const idTokenFor = async (email: string) => {
  const auth = getAuth(adminApp);
  try { await auth.createUser({ email, emailVerified: true, password: 'test-password-1' }); } catch { /* exists */ }
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'test-password-1', returnSecureToken: true }),
  });
  return (await response.json()).idToken as string;
};

/** What the person does in the browser: open the authorization URL, see the page, sign in. */
const signInThroughBrowser = async (authorizationUrl: URL, email: string) => {
  const authorize = await fetch(authorizationUrl, { redirect: 'manual' });
  expect(authorize.status).toBe(302);
  const loginUrl = new URL(authorize.headers.get('location')!);
  expect(loginUrl.href.startsWith(`${base}login?request=`)).toBe(true);
  const page = await fetch(loginUrl);
  const html = await page.text();
  expect(page.headers.get('x-frame-options')).toBe('DENY');
  expect(html).toContain('<strong>Claude &lt;test&gt;</strong> wants to connect'); // Client names are escaped.
  // Phones finish with a tap on a real link (app links need a user gesture); desktops also continue automatically.
  expect(html).toContain('id="continue-link"');
  expect(html).toMatch(/if \(!\/Android\|iPhone/);
  const request = loginUrl.searchParams.get('request')!;
  const result = await fetch(`${base}login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request, idToken: await idTokenFor(email) }) });
  return { status: result.status, body: await result.json(), request };
};

const connect = async (provider: TestClientProvider) => {
  const client = new Client({ name: 'claude-test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}mcp`), { authProvider: provider }));
  return client;
};

/** Full first connection: registration, sign-in, code exchange; returns a connected client. */
const authorizeAndConnect = async (email = MEMBER) => {
  const provider = new TestClientProvider();
  await expect(connect(provider)).rejects.toBeInstanceOf(UnauthorizedError);
  expect(provider.info?.client_id).toBeTruthy();
  const signIn = await signInThroughBrowser(provider.authorizationUrl!, email);
  expect(signIn.status).toBe(200);
  // The code goes back to the registered callback together with the client's own state.
  const back = new URL(signIn.body.redirect);
  expect(back.origin + back.pathname).toBe(CALLBACK);
  expect(back.searchParams.get('state')).toMatch(/^state-/);
  expect(back.searchParams.get('state')).toBe(provider.authorizationUrl!.searchParams.get('state'));
  const code = back.searchParams.get('code')!;
  const transport = new StreamableHTTPClientTransport(new URL(`${base}mcp`), { authProvider: provider });
  await transport.finishAuth(code);
  return { provider, client: await connect(provider), code };
};

const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ text?: string }> };
  return { isError: result.isError, text: result.content[0]?.text || '', data: result.isError ? undefined : JSON.parse(result.content[0].text!) };
};

describe.skipIf(!emulated)('hosted connector (emulators)', () => {
  beforeAll(async () => {
    adminApp = initializeApp({ projectId: 'demo-ftb' }, `remote-${Date.now()}`);
    db = getFirestore(adminApp);
    for (const name of [...Object.values(COLLECTIONS), 'photos', 'photoIndexes', 'documents', 'mcpBackups', 'members']) {
      const docs = await db.collection(name).listDocuments();
      await Promise.all(docs.map(doc => doc.delete()));
    }
    await db.doc(`members/${MEMBER}`).set(member('editor'));
    await db.doc('archive/familyTree').set(JSON.parse(JSON.stringify(tree)));
    await db.doc('archive/treeSuggestions').delete();
    for (const photo of rawPhotos) await db.collection('photos').doc(photo.id).set(JSON.parse(JSON.stringify(photo)));
    // p3 is migrated: its search data lives in photoIndexes, and the copy left in its record is outdated.
    const p3 = rawPhotos.find(photo => photo.id === 'p3')!;
    await db.doc('photoIndexes/p3').set(JSON.parse(JSON.stringify({ faceRecognition: { ...p3.faceRecognition, faces: [...p3.faceRecognition!.faces, { id: 'e', x: 50, y: 50, width: 10, height: 10, confidence: 1, embedding: [0.6] }] } })));

    await db.doc('documents/d1').set({ id: 'd1', pages: [{ id: 'x', fileName: 'a.jpg', originalUrl: 'u', thumbnailUrl: 'u', aspect: 0.7 }], uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: 'List', notes: '' });

    // The endpoint needs its own address before it is created.
    let app: ReturnType<typeof createRemoteApp> | undefined;
    server = http.createServer((req, res) => app!(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://localhost:${(server.address() as AddressInfo).port}/`;
    app = createRemoteApp({ db, auth: getAuth(adminApp), baseUrl: new URL(base), webConfig: { apiKey: 'demo', authDomain: 'demo-ftb.firebaseapp.com', projectId: 'demo-ftb' }, now: () => clock });
  });

  afterAll(async () => {
    await new Promise(resolve => server?.close(resolve));
    if (adminApp) await deleteApp(adminApp);
  });

  it('publishes OAuth discovery documents and asks for a token', async () => {
    const resource = await (await fetch(`${base}.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource).toMatchObject({ resource: `${base}mcp`, authorization_servers: [base], scopes_supported: ['archive'] });
    const metadata = await (await fetch(`${base}.well-known/oauth-authorization-server`)).json();
    expect(metadata).toMatchObject({ issuer: base, registration_endpoint: `${base}register`, code_challenge_methods_supported: ['S256'] });

    const anonymous = await fetch(`${base}mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{}' });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('www-authenticate')).toContain(`resource_metadata="${base}.well-known/oauth-protected-resource/mcp"`);
  });

  it('only registers clients that return to Claude or this computer', async () => {
    const register = (redirect_uris: string[]) => fetch(`${base}register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'x', redirect_uris, token_endpoint_auth_method: 'none' }) });
    expect((await register(['https://claude.ai/api/mcp/auth_callback'])).status).toBe(201);
    expect((await register(['http://127.0.0.1:5555/cb'])).status).toBe(201);
    const evil = await register(['https://evil.example/callback']);
    expect(evil.status).toBe(400);
    expect((await evil.json()).error).toBe('invalid_client_metadata');
    expect((await register(['https://claude.ai.evil.example/cb'])).status).toBe(400);
    expect((await register(['http://claude.ai/cb'])).status).toBe(400);
  });

  it('connects a family member and serves the tools as that person', async () => {
    const { client } = await authorizeAndConnect();
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    expect(tools).toContain('search_photos');
    expect(tools).toContain('suggest_relative');
    expect(tools).not.toContain('upload_photos'); // Needs files on the user's own computer.
    expect(client.getInstructions()).toContain('only ever suggestions');

    expect((await call(client, 'archive_overview')).data).toMatchObject({ photos: 4, familyTree: { people: 6 } });
    expect((await call(client, 'search_photos', { text: 'skolka' })).data.photos.map((photo: any) => photo.id)).toEqual(['p1']);

    // Documents can be read and edited; adding scans needs files on the user's own computer.
    expect(tools).toEqual(expect.arrayContaining(['search_documents', 'get_document', 'view_document', 'update_document']));
    expect(tools).not.toContain('create_document');
    expect(tools).not.toContain('add_document_pages');
    expect((await call(client, 'update_document', { documentId: 'd1', name: 'List z frontu' })).data).toMatchObject({ saved: true, changed: ['name'] });
    expect((await db.doc('documents/d1').get()).data()).toMatchObject({ name: 'List z frontu', description: 'List' });
    expect((await call(client, 'search_documents', { text: 'frontu' })).data.documents.map((document: any) => document.id)).toEqual(['d1']);
    await db.collection('mcpBackups').listDocuments().then(docs => Promise.all(docs.map(doc => doc.delete())));

    // A suggestion is written in a transaction, with an audit entry naming the person.
    const saved = await call(client, 'suggest_photo_details', { photoId: 'p3', date: '1975', reason: 'test' });
    expect(saved.data).toMatchObject({ saved: true, suggested: ['date'] });
    const photo = (await db.doc('photos/p3').get()).data()!;
    expect(photo).toMatchObject({ dateOfPhoto: '1975', changedBy: MEMBER, changedVia: 'claude', aiMetadata: { dateOfPhoto: { value: '1975', suggestedBy: 'Claude', reason: 'test' } } });
    expect(photo.faceRecognition.faces).toHaveLength(1); // Untouched.
    expect((await db.doc('photoIndexes/p3').get()).data()!.faceRecognition.faces).toHaveLength(2); // Untouched.
    const audit = (await db.collection('mcpBackups').where('target', '==', 'photos/p3').get()).docs.map(doc => doc.data());
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ by: MEMBER, fields: ['dateOfPhoto', 'aiMetadata.dateOfPhoto'], before: { dateOfPhoto: '' } });
    expect(JSON.stringify(audit)).not.toContain('embedding');

    // Faces come from the index record: its second face can be named.
    expect((await call(client, 'get_photo', { photoId: 'p3' })).data).toMatchObject({ detectedFaces: 2 });
    expect((await call(client, 'suggest_face_name', { photoId: 'p3', person: 'Ján Hyža', faceId: 'e' })).data).toMatchObject({ saved: true });
    expect((await db.doc('photos/p3').get()).data()!.faceTags).toEqual([expect.objectContaining({ name: 'Ján Hyža', x: 55, y: 55, aiSuggested: true })]);
    // Confirmed data stays protected exactly as with the local connector.
    expect((await call(client, 'suggest_photo_details', { photoId: 'p1', location: 'Bratislava' })).text).toContain('already has a place');

    // Tree suggestions and withdrawal.
    const relative = await call(client, 'suggest_relative', { person: 'Filip Hyža', relation: 'spouse', name: 'Veronika Hyžová' });
    expect(relative.data.saved).toBe(true);
    expect((await db.doc('archive/treeSuggestions').get()).data()!.suggestions).toHaveLength(1);
    await call(client, 'withdraw_suggestion', { treeSuggestionId: relative.data.suggestionId });
    await call(client, 'withdraw_suggestion', { photoId: 'p3', field: 'date' });
    expect((await db.doc('photos/p3').get()).data()).toMatchObject({ dateOfPhoto: '' });
    expect((await db.doc('photos/p3').get()).data()!.aiMetadata).toBeUndefined();
    await client.close();
  });

  it('logs why a request was refused, without tokens or arguments', async () => {
    const { provider, client } = await authorizeAndConnect();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const response = await fetch(`${base}mcp`, { method: 'POST', headers: { Authorization: `Bearer ${provider.saved.access_token}`, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2099-01-01' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { secret: 'x' } }) });
    expect(response.status).toBe(400);
    const line = warn.mock.calls.find(call => call[0] === 'MCP request refused');
    warn.mockRestore();
    expect(line).toBeTruthy();
    const logged = JSON.parse(line![1]);
    expect(logged).toMatchObject({ methods: ['tools/list'], protocolVersionHeader: '2099-01-01', initializeVersion: null });
    expect(logged.reason).toContain('Unsupported protocol version');
    expect(line!.join(' ')).not.toContain(provider.saved.access_token);
    expect(line!.join(' ')).not.toContain('secret');
    await client.close();
  });

  it('stores codes and tokens only as hashes', async () => {
    const { provider, code } = await authorizeAndConnect();
    const ids = (await db.collection(COLLECTIONS.tokens).listDocuments()).map(doc => doc.id);
    expect(ids).not.toContain(provider.saved.access_token);
    expect(ids).not.toContain(provider.saved.refresh_token);
    expect(ids.every(id => /^[0-9a-f]{64}$/.test(id))).toBe(true);
    // A code works once.
    const again = await fetch(`${base}token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: provider.verifier, client_id: provider.info.client_id, redirect_uri: CALLBACK }) });
    expect(again.status).toBe(400);
    expect((await again.json()).error).toBe('invalid_grant');
  });

  it('refuses people without a member record', async () => {
    const provider = new TestClientProvider();
    await expect(connect(provider)).rejects.toBeInstanceOf(UnauthorizedError);
    const signIn = await signInThroughBrowser(provider.authorizationUrl!, STRANGER);
    expect(signIn.status).toBe(403);
    expect(signIn.body.error).toContain('does not have access');
    // The link stays usable for the right account; a forged token is refused.
    const forged = await fetch(`${base}login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request: signIn.request, idToken: 'not-a-token' }) });
    expect(forged.status).toBe(403);
  });

  it('cancelling returns access_denied to Claude', async () => {
    const provider = new TestClientProvider();
    await expect(connect(provider)).rejects.toBeInstanceOf(UnauthorizedError);
    const loginUrl = new URL((await fetch(provider.authorizationUrl!, { redirect: 'manual' })).headers.get('location')!);
    const cancel = await fetch(`${base}login/cancel?request=${loginUrl.searchParams.get('request')}`, { redirect: 'manual' });
    const back = new URL(cancel.headers.get('location')!);
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe(provider.authorizationUrl!.searchParams.get('state'));
    expect((await fetch(loginUrl)).status).toBe(400); // Used up.
  });

  it('refreshes expired access tokens with rotating refresh tokens', async () => {
    const { provider, client } = await authorizeAndConnect();
    const firstRefresh = provider.saved.refresh_token;
    clock += LIFETIME.access + 1000; // The access token expires…
    const reconnected = await connect(provider); // …and the SDK refreshes it.
    expect((await call(reconnected, 'archive_overview')).data.photos).toBe(4);
    expect(provider.saved.refresh_token).not.toBe(firstRefresh);
    const reuse = await fetch(`${base}token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: firstRefresh, client_id: provider.info.client_id }) });
    expect(reuse.status).toBe(400);
    await client.close(); await reconnected.close();
  });

  it('writes file details field by field, and loses nothing when they change meanwhile', async () => {
    const files = db.doc('photoFiles/p1'), { writer } = new AdminSource(db, MEMBER, 'editor'), scan = '7b.x`y-1', photo = (await db.doc('photos/p1').get()).data();
    await files.delete();
    await writer!.updatePhoto('p1', () => ({ [`fileDetails.${scan}.back`]: 'Ján Vzor', [`fileDetails.${scan}.path`]: undefined }));
    expect((await files.get()).data()).toEqual({ scans: { [scan]: { back: 'Ján Vzor' } }, changedBy: MEMBER, changedVia: 'claude' });
    // Transactions of the Admin SDK lock what they read, so the other change waits or this one is run again; neither is lost.
    let other: Promise<unknown> | undefined;
    await writer!.updatePhoto('p1', () => { other ??= files.update(new FieldPath('scans', scan, 'comment'), 'Vzorov'); return { [`fileDetails.${scan}.back`]: 'Eva Vzorová' }; });
    await other;
    expect((await files.get()).data()!.scans).toEqual({ [scan]: { back: 'Eva Vzorová', comment: 'Vzorov' } });
    expect((await db.doc('photos/p1').get()).data()).toEqual(photo);
    await files.delete();
  });

  it('makes, changes and dissolves a series', async () => {
    const { client } = await authorizeAndConnect(), photo = async (id: string) => (await db.doc(`photos/${id}`).get()).data()!;
    const before = await photo('p4'), backups = async () => (await db.collection('mcpBackups').get()).size;
    const { series } = (await call(client, 'create_series', { name: 'Vzorov', photoIds: ['p3', 'p4'], coverPhotoId: 'p4' })).data;
    expect(series).toMatchObject({ name: 'Vzorov', photos: 2 });
    expect((await photo('p4')).series).toEqual({ id: series.id, name: 'Vzorov', cover: true });
    expect((await call(client, 'list_series')).data.series).toMatchObject([{ id: series.id, coverPhotoId: 'p4' }]); // not from the cache
    const count = await backups();
    expect((await call(client, 'update_series', { series: series.id, addPhotoIds: ['p3'] })).data.results).toEqual([{ photoId: 'p3', done: true }]);
    expect(await backups()).toBe(count);
    await call(client, 'update_series', { series: 'Vzorov', name: 'Výlet', removePhotoIds: ['p3'] });
    expect([(await photo('p3')).series, (await photo('p3')).notInSeries, (await photo('p4')).series.name]).toEqual([undefined, [series.id], 'Výlet']);
    expect((await call(client, 'dissolve_series', { series: 'Výlet' })).data).toMatchObject({ saved: true, series: { photos: 0 } });
    expect(await photo('p4')).toEqual({ ...before, changedBy: MEMBER, changedVia: 'claude' });
    await client.close();
  });

  it('saves details, marks and notes of Claude\'s', async () => {
    const { client } = await authorizeAndConnect(), record = async (path: string) => (await db.doc(path).get()).data();
    const before = await record('photos/p4');
    expect((await call(client, 'set_needs_rescan', { photoIds: ['p4', 'nope'], needsRescan: true })).data).toMatchObject({ saved: true, results: [{ done: true }, { done: false }] });
    expect(await record('photos/p4')).toMatchObject({ needsRescan: true });
    await call(client, 'set_needs_rescan', { photoIds: ['p4'], needsRescan: false });
    expect(await record('photos/p4')).toEqual({ ...before, needsRescan: false, changedBy: MEMBER, changedVia: 'claude' });
    expect((await call(client, 'update_file_details', { photoId: 'p4', back: 'Ján Vzor', path: 'Vzorov\\img4.tif' })).data.saved).toBe(true);
    expect((await call(client, 'update_file_details', { photoId: 'p4', path: '' })).text).toContain('replace: true');
    await call(client, 'update_file_details', { photoId: 'p4', path: '', replace: true });
    expect((await record('photoFiles/p4'))!.scans).toEqual({ 'p4-legacy-v1': { back: 'Ján Vzor' } });
    const { notes } = (await call(client, 'add_photo_notes', { photoId: 'p4', text: 'Dvor' })).data;
    await db.doc('photos/p4').update({ mergedIds: ['old'] });
    expect((await call(client, 'update_file_details', { photoId: 'old', originalScan: 'img7' })).data).toMatchObject({ saved: true, photoId: 'p4', joined: ['old was joined into p4'] });
    expect((await call(client, 'update_file_details', { photoId: 'nope', originalScan: 'img7' })).text).toBe('No photo with id "nope".');
    expect((await call(client, 'edit_photo_note', { photoId: 'p4', paragraph: notes, replacement: 'Záhrada' })).data.notes).toMatch(/^Poznámka \(Claude, \d+\. \d+\. \d{4}\):\nZáhrada$/);
    const { data } = await call(client, 'suggest_photo_details', { photos: [{ photoId: 'p4', location: 'Vzorov' }, { photoId: 'p3', location: 'Vzorov' }] });
    expect(data.results).toMatchObject([{ done: false }, { done: true, suggested: ['place'] }]);
    await call(client, 'withdraw_suggestion', { photoId: 'p3', field: 'location' });
    await Promise.all(['photoFiles/p4', 'photoNotes/p4'].map(path => db.doc(path).delete()));
    await client.close();
  });

  it('the local connector writes them under the real rules, and notices a change of any record it read', async () => {
    const home = process.env.FTB_MCP_HOME = await mkdtemp(path.join(os.tmpdir(), 'ftb-remote-'));
    const token = await idTokenFor(MEMBER), real = fetch, scan = '7b.x`y\\-1', files = db.doc('photoFiles/p1');
    let meanwhile: (() => Promise<unknown>) | undefined;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const change = init?.method && meanwhile;
      if (change) { meanwhile = undefined; await change(); }
      return real(url.replace('https://firestore.googleapis.com', `http://${process.env.FIRESTORE_EMULATOR_HOST}`), init);
    });
    const credentials = { firebaseConfig: { apiKey: 'demo', authDomain: '', projectId: 'demo-ftb', storageBucket: '', messagingSenderId: '', appId: '' }, refreshToken: '', email: MEMBER, referer: '', savedAt: '' };
    const { writer } = new FirestoreSource(credentials, { email: MEMBER, token: async () => token } as IdTokenProvider);
    try {
      await files.delete();
      await writer.updatePhoto('p1', () => ({ [`fileDetails.${scan}.path`]: undefined })); // creates the record
      const stored = async () => (await db.doc('photos/p1').get()).data()!, series = { id: 's1', name: 'Vzorov' };
      await writer.updatePhoto('p1', photo => planPutInSeries(photo, series, false));
      expect((await stored()).series).toEqual(series);
      await writer.updatePhoto('p1', photo => planEditSeries(photo, 's1', null));
      expect(await stored()).not.toHaveProperty('series');
      const before = (await db.doc('photos/p1').get()).data();
      for (const [record, other] of [['photos/p1', { description: 'Vzorov' }], ['photoNotes/p1', { notes: 'Vzorov' }], ['photoFiles/p1', { scans: { other: { back: 'Vzorov' } } }], ['photoIndexes/p1', { updatedAt: 1 }]] as const) {
        let plans = 0;
        meanwhile = () => db.doc(record).set(other, { merge: true });
        await writer.updatePhoto('p1', () => ({ [`fileDetails.${scan}.back`]: `Ján Vzor ${++plans}` }));
        expect([record, plans]).toEqual([record, 2]);
        expect((await db.doc(record).get()).data()).toMatchObject(other);
      }
      expect((await files.get()).data()).toEqual({ scans: { other: { back: 'Vzorov' }, [scan]: { back: 'Ján Vzor 2' } }, changedBy: MEMBER, changedVia: 'claude' });
      expect((await db.doc('photos/p1').get()).data()).toEqual({ ...before, description: 'Vzorov' });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.FTB_MCP_HOME;
      await rm(home, { recursive: true, force: true });
      await Promise.all(['photoFiles/p1', 'photoNotes/p1', 'photoIndexes/p1'].map(record => db.doc(record).delete()));
      await db.doc('photos/p1').set(JSON.parse(JSON.stringify(rawPhotos.find(({ id }) => id === 'p1'))));
    }
  });

  it('someone made a relative keeps reading, but loses writing and the notes within a minute', async () => {
    const { client } = await authorizeAndConnect();
    await call(client, 'add_photo_notes', { photoId: 'p2', text: 'Only for editors' });
    expect((await call(client, 'get_photo', { photoId: 'p2' })).text).toContain('Only for editors');
    await db.doc(`members/${MEMBER}`).set(member('relative'));
    clock += 61_000; // Past the cache of roles.
    expect((await call(client, 'search_photos', { text: 'skolka' })).data.photos).toHaveLength(1);
    expect((await call(client, 'get_photo', { photoId: 'p2' })).text).not.toContain('Only for editors');
    const refused = await call(client, 'suggest_photo_details', { photoId: 'p2', location: 'Nitra', reason: 'test' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('“Suggest a correction” in the app');
    await db.doc(`members/${MEMBER}`).set(member('editor'));
    clock += 61_000;
    await client.close();
  });

  it('cuts off a removed member within a minute', async () => {
    const { provider, client } = await authorizeAndConnect();
    expect((await call(client, 'archive_overview')).isError).toBeFalsy();
    await db.doc(`members/${MEMBER}`).delete();
    clock += 61_000; // Past the cache of roles.
    const response = await fetch(`${base}mcp`, { method: 'POST', headers: { Authorization: `Bearer ${provider.saved.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
    expect(response.status).toBe(401);
    const refresh = await fetch(`${base}token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: provider.saved.refresh_token, client_id: provider.info.client_id }) });
    expect(refresh.status).toBe(400);
    await db.doc(`members/${MEMBER}`).set(member('editor'));
    await client.close();
  });
});
