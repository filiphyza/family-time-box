import express, { type Request, type Response } from 'express';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { Role } from '../../../utils/roles';
import { CachedArchive } from '../archive';
import { createServer } from '../tools';
import { AdminSource } from './adminSource';
import { FamilyOAuthProvider, SCOPE } from './oauth';
import { loginPage, messagePage, type WebConfig } from './loginPage';

export interface RemoteSettings {
  db: Firestore;
  auth: Auth;
  /** Public base URL, ending in "/". The MCP endpoint is <base>mcp. */
  baseUrl: URL;
  webConfig: WebConfig;
  redirectHosts?: string[];
  now?: () => number;
}

/**
 * The hosted connector: OAuth (discovery, client registration, authorize, token, revoke) from the
 * MCP SDK backed by FamilyOAuthProvider, the Google sign-in page, and the MCP endpoint itself.
 * The MCP endpoint is stateless: each POST gets a fresh server bound to the signed-in person.
 */
export const createRemoteApp = (settings: RemoteSettings) => {
  const baseUrl = settings.baseUrl;
  const mcpUrl = new URL('mcp', baseUrl);
  const provider = new FamilyOAuthProvider(settings);
  // One cached archive per person and role: a relative's has no internal notes. Writes invalidate it.
  const archives = new Map<string, CachedArchive>();
  const archiveFor = (email: string, role: Role) => {
    const key = `${role} ${email}`;
    let archive = archives.get(key);
    if (!archive) { archive = new CachedArchive(new AdminSource(settings.db, email, role)); archives.set(key, archive); }
    return archive;
  };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Exactly one proxy (Google's front end) sits before Cloud Run; the rate limiter needs the client address.
  app.use((_req, res, next) => {
    res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    next();
  });

  app.use(mcpAuthRouter({
    provider, issuerUrl: baseUrl, resourceServerUrl: mcpUrl, scopesSupported: [SCOPE], resourceName: 'Family Time Box',
  }));

  const html = (res: Response, status: number, body: string) => res.status(status).type('html').set('Cache-Control', 'no-store').send(body);

  app.get('/login', async (req: Request, res: Response) => {
    const id = String(req.query.request || '');
    const request = await provider.pendingRequest(id);
    if (!request) return html(res, 400, messagePage('Link expired', 'This sign-in link has expired or was already used. Start connecting again from Claude.'));
    html(res, 200, loginPage({ requestId: id, clientName: request.clientName, redirectHost: new URL(request.redirectUri).host, webConfig: settings.webConfig }));
  });

  app.post('/login', express.json({ limit: '20kb' }), async (req: Request, res: Response) => {
    const { request, idToken } = req.body || {};
    if (typeof request !== 'string' || typeof idToken !== 'string') return res.status(400).json({ error: 'Missing sign-in details.' });
    try {
      res.set('Cache-Control', 'no-store').json({ redirect: await provider.completeSignIn(request, idToken) });
    } catch (error) {
      const status = error instanceof OAuthError && error.errorCode === 'access_denied' ? 403 : 400;
      res.status(status).json({ error: (error as Error).message });
    }
  });

  app.get('/login/cancel', async (req: Request, res: Response) => {
    const redirect = await provider.cancelSignIn(String(req.query.request || ''));
    if (redirect) return res.redirect(302, redirect);
    html(res, 400, messagePage('Link expired', 'This sign-in link has expired or was already used.'));
  });

  const bearer = requireBearerAuth({ verifier: provider, requiredScopes: [SCOPE], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });

  app.post('/mcp', bearer, express.json({ limit: '1mb' }), async (req: Request, res: Response) => {
    const email = String(req.auth?.extra?.email || '');
    const role = req.auth?.extra?.role as Role;
    const server = createServer(async () => archiveFor(email, role), { localFileUploads: false });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    // A refused request is logged with what identifies it (no tokens, no arguments): the JSON-RPC
    // method(s), the protocol version the client asked for, and the transport's reason.
    transport.onerror = error => {
      const messages = Array.isArray(req.body) ? req.body : [req.body];
      console.warn('MCP request refused', JSON.stringify({
        reason: error.message.slice(0, 300),
        methods: messages.map(message => (message && typeof message === 'object' && 'method' in message) ? String(message.method) : 'response').slice(0, 10),
        protocolVersionHeader: req.get('mcp-protocol-version') || null,
        initializeVersion: messages.find(message => message?.method === 'initialize')?.params?.protocolVersion ?? null,
        sessionIdHeader: Boolean(req.get('mcp-session-id')),
        userAgent: (req.get('user-agent') || '').slice(0, 60),
      }));
    };
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('MCP request failed', error);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });
  // Stateless: no server-sent event stream and no sessions to end.
  app.all('/mcp', (_req: Request, res: Response) => { res.set('Allow', 'POST').status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }); });

  app.get('/', (_req: Request, res: Response) => html(res, 200, messagePage('Family Time Box connector',
    `This is the family archive's connector for Claude. In Claude, add a custom connector with the address ${mcpUrl.href}`)));

  return app;
};
