import { createHash, randomBytes } from 'node:crypto';
import type { Response } from 'express';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { memberId, parseMember, type Role } from '../../../utils/roles';
import { AccessDeniedError, InvalidClientMetadataError, InvalidGrantError, InvalidRequestError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

/**
 * OAuth 2.1 for the hosted connector, as claude.ai expects: dynamic client registration, PKCE,
 * a Google sign-in through Firebase Auth, and rotating refresh tokens.
 *
 * Who may connect, and what they may do, is their member record (Firestore members/{email}), which
 * the app's security rules use too. It is checked at sign-in, on every token refresh and on every
 * request, so a removed address or another role takes effect within a minute.
 *
 * Codes and tokens are random and stored only as SHA-256 hashes, in collections the app's rules
 * never expose (only the Admin SDK can read them).
 */

export const SCOPE = 'archive';
export const COLLECTIONS = { clients: 'mcpClients', requests: 'mcpAuthRequests', codes: 'mcpCodes', tokens: 'mcpTokens' } as const;
export const LIFETIME = { request: 10 * 60_000, code: 5 * 60_000, access: 60 * 60_000, refresh: 30 * 24 * 60 * 60_000 };
const ROLE_CACHE_MS = 60_000;
/** Where sign-in may send a code: Claude's web app, plus loopback for Claude Code and local tools. */
export const DEFAULT_REDIRECT_HOSTS = ['claude.ai', 'claude.com'];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const secret = () => randomBytes(32).toString('base64url');
export const hashOf = (value: string) => createHash('sha256').update(value).digest('hex');
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export const redirectAllowed = (uri: string, hosts: string[]): boolean => {
  let url: URL;
  try { url = new URL(uri); } catch { return false; }
  if (url.hash) return false;
  if (url.protocol === 'http:') return LOOPBACK.has(url.hostname);
  return url.protocol === 'https:' && hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
};

interface StoredGrant { clientId: string; email: string; uid: string; scopes: string[]; resource?: string; expiresAt: number }
interface StoredToken extends StoredGrant { kind: 'access' | 'refresh' }
interface StoredCode extends StoredGrant { redirectUri: string; codeChallenge: string }
export interface AuthRequest { clientId: string; clientName: string; redirectUri: string; codeChallenge: string; state?: string; scopes: string[]; resource?: string; expiresAt: number }

export interface ProviderSettings {
  db: Firestore;
  auth: Auth;
  /** The endpoint's public base URL, e.g. https://mcp-abc123-ew.a.run.app/ */
  baseUrl: URL;
  redirectHosts?: string[];
  now?: () => number;
}

export class FamilyOAuthProvider implements OAuthServerProvider {
  private readonly roles = new Map<string, { at: number; role: Role }>();
  private readonly now: () => number;
  private readonly redirectHosts: string[];

  constructor(private readonly settings: ProviderSettings) {
    this.now = settings.now || Date.now;
    this.redirectHosts = settings.redirectHosts || DEFAULT_REDIRECT_HOSTS;
  }

  private get db() { return this.settings.db; }
  private col(name: keyof typeof COLLECTIONS) { return this.db.collection(COLLECTIONS[name]); }

  /** What the person with this address may do in the archive, null when nothing. Remembered for a minute. */
  async roleOf(email: string | undefined): Promise<Role | null> {
    const id = memberId(email || '');
    if (!id || id.includes('/')) return null;
    const known = this.roles.get(id);
    if (known && this.now() - known.at <= ROLE_CACHE_MS) return known.role;
    const at = this.now(), role = parseMember(id, (await this.db.doc(`members/${id}`).get()).data())?.role ?? null;
    if (role) this.roles.set(id, { at, role }); else this.roles.delete(id);
    return role;
  }

  readonly clientsStore: OAuthRegisteredClientsStore = {
    getClient: async clientId => {
      const doc = await this.col('clients').doc(clientId).get();
      if (!doc.exists) return undefined;
      const { registeredAt, ...client } = doc.data()!;
      return client as OAuthClientInformationFull;
    },
    registerClient: async client => {
      const uris = client.redirect_uris || [];
      if (!uris.length) throw new InvalidClientMetadataError('redirect_uris is required.');
      const refused = uris.filter(uri => !redirectAllowed(String(uri), this.redirectHosts));
      if (refused.length) throw new InvalidClientMetadataError(`This server only signs in Claude (claude.ai) and local tools; refused redirect_uris: ${refused.join(', ')}`);
      const full = client as OAuthClientInformationFull;
      await this.col('clients').doc(full.client_id).set({ ...plain(full), registeredAt: this.now() });
      return full;
    },
  };

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const id = secret();
    const request: AuthRequest = {
      clientId: client.client_id, clientName: String(client.client_name || 'An application').slice(0, 100),
      redirectUri: params.redirectUri, codeChallenge: params.codeChallenge, scopes: [SCOPE],
      ...(params.state !== undefined ? { state: params.state } : {}), ...(params.resource ? { resource: params.resource.href } : {}),
      expiresAt: this.now() + LIFETIME.request,
    };
    await this.col('requests').doc(hashOf(id)).set(request);
    res.redirect(302, new URL(`login?request=${encodeURIComponent(id)}`, this.settings.baseUrl).href);
  }

  /** The pending sign-in behind a login page, or undefined when unknown or expired. */
  async pendingRequest(id: string): Promise<AuthRequest | undefined> {
    if (!id) return undefined;
    const doc = await this.col('requests').doc(hashOf(id)).get();
    const request = doc.data() as AuthRequest | undefined;
    return request && request.expiresAt > this.now() ? request : undefined;
  }

  private redirectWith(request: AuthRequest, params: Record<string, string>) {
    const url = new URL(request.redirectUri);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (request.state !== undefined) url.searchParams.set('state', request.state);
    return url.href;
  }

  /**
   * Finishes a sign-in: checks the Firebase ID token from the login page and the member record, then
   * hands the client an authorization code. Returns the URL to send the browser to.
   */
  async completeSignIn(requestId: string, idToken: string): Promise<string> {
    const ref = this.col('requests').doc(hashOf(requestId));
    const request = await this.pendingRequest(requestId);
    if (!request) throw new InvalidRequestError('This sign-in link has expired. Start connecting again from Claude.');
    let decoded;
    try { decoded = await this.settings.auth.verifyIdToken(idToken, true); }
    catch { throw new AccessDeniedError('Google sign-in could not be verified. Try again.'); }
    const email = decoded.email?.toLowerCase();
    if (!email || decoded.email_verified !== true) throw new AccessDeniedError('This Google account has no verified email address.');
    if (!await this.roleOf(email)) throw new AccessDeniedError(`${email} does not have access to the family archive.`);
    const code = secret();
    const stored: StoredCode = { clientId: request.clientId, email, uid: decoded.uid, scopes: request.scopes, redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge, ...(request.resource ? { resource: request.resource } : {}), expiresAt: this.now() + LIFETIME.code };
    // The request is single-use: whoever completes it first gets the code.
    await this.db.runTransaction(async tx => {
      if (!(await tx.get(ref)).exists) throw new InvalidRequestError('This sign-in link was already used. Start connecting again from Claude.');
      tx.delete(ref);
      tx.create(this.col('codes').doc(hashOf(code)), stored);
    });
    return this.redirectWith(request, { code });
  }

  /** The user cancelled on the login page. */
  async cancelSignIn(requestId: string): Promise<string | undefined> {
    const request = await this.pendingRequest(requestId);
    if (!request) return undefined;
    await this.col('requests').doc(hashOf(requestId)).delete();
    return this.redirectWith(request, { error: 'access_denied', error_description: 'Sign-in was cancelled.' });
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const stored = (await this.col('codes').doc(hashOf(code)).get()).data() as StoredCode | undefined;
    if (!stored || stored.clientId !== client.client_id || stored.expiresAt <= this.now()) throw new InvalidGrantError('Invalid or expired authorization code.');
    return stored.codeChallenge;
  }

  private async issueTokens(grant: Omit<StoredGrant, 'expiresAt'>): Promise<OAuthTokens> {
    const access = secret(), refresh = secret();
    const batch = this.db.batch();
    batch.create(this.col('tokens').doc(hashOf(access)), { ...grant, kind: 'access', expiresAt: this.now() + LIFETIME.access } satisfies StoredToken);
    batch.create(this.col('tokens').doc(hashOf(refresh)), { ...grant, kind: 'refresh', expiresAt: this.now() + LIFETIME.refresh } satisfies StoredToken);
    await batch.commit();
    return { access_token: access, token_type: 'Bearer', expires_in: LIFETIME.access / 1000, refresh_token: refresh, scope: grant.scopes.join(' ') };
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    const ref = this.col('codes').doc(hashOf(code));
    const stored = await this.db.runTransaction(async tx => {
      const value = (await tx.get(ref)).data() as StoredCode | undefined;
      if (!value || value.clientId !== client.client_id || value.expiresAt <= this.now()) throw new InvalidGrantError('Invalid or expired authorization code.');
      if (redirectUri && redirectUri !== value.redirectUri) throw new InvalidGrantError('redirect_uri does not match the authorization request.');
      if (resource && value.resource && resource.href !== value.resource) throw new InvalidGrantError('resource does not match the authorization request.');
      tx.delete(ref); // Codes work once.
      return value;
    });
    const { email, uid, scopes, resource: granted } = stored;
    return this.issueTokens({ clientId: client.client_id, email, uid, scopes, ...(granted ? { resource: granted } : {}) });
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, _scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const ref = this.col('tokens').doc(hashOf(refreshToken));
    const stored = await this.db.runTransaction(async tx => {
      const value = (await tx.get(ref)).data() as StoredToken | undefined;
      if (!value || value.kind !== 'refresh' || value.clientId !== client.client_id || value.expiresAt <= this.now()) throw new InvalidGrantError('Invalid or expired refresh token.');
      if (resource && value.resource && resource.href !== value.resource) throw new InvalidGrantError('resource does not match the grant.');
      tx.delete(ref); // Refresh tokens rotate: each works once.
      return value;
    });
    if (!await this.roleOf(stored.email)) throw new InvalidGrantError(`${stored.email} no longer has access to the family archive.`);
    const { email, uid, scopes, resource: granted } = stored;
    return this.issueTokens({ clientId: client.client_id, email, uid, scopes, ...(granted ? { resource: granted } : {}) });
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const stored = (await this.col('tokens').doc(hashOf(token)).get()).data() as StoredToken | undefined;
    if (!stored || stored.kind !== 'access' || stored.expiresAt <= this.now()) throw new InvalidTokenError('Invalid or expired access token.');
    const role = await this.roleOf(stored.email);
    if (!role) throw new InvalidTokenError(`${stored.email} no longer has access to the family archive.`);
    return {
      token, clientId: stored.clientId, scopes: stored.scopes, expiresAt: Math.floor(stored.expiresAt / 1000),
      ...(stored.resource ? { resource: new URL(stored.resource) } : {}), extra: { email: stored.email, uid: stored.uid, role },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const ref = this.col('tokens').doc(hashOf(request.token));
    const stored = (await ref.get()).data() as StoredToken | undefined;
    if (stored && stored.clientId === client.client_id) await ref.delete();
  }
}
