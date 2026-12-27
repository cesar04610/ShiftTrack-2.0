import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  OAuthServerProvider,
  AuthorizationParams,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError,
  OAuthError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { pool, transaction, context, admin } from './db.js';
import { digest, identity, passwordAccounts, recordFailedLogin } from './security.js';
import { writeAudit } from './audit-detail.js';
import { assert, type User } from '../../../packages/domain/index.js';

// Connections from AI assistants (Claude, ChatGPT, …) through MCP, authorized with OAuth 2.1.
// The assistant registers itself and the person signs in on a Mostrador page. An administrator's
// grant reads their branch; the owner's reads every active branch (branch_id empty) and the
// assistant names the branch in each question. Grants are revoked from Configuración.

export const SCOPE = 'lectura';
const REQUEST_MINUTES = 10;
const CODE_MINUTES = 5;
const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 30;

// The public address of this server. Railway sits behind one proxy (trust proxy), so the request
// already says https and the public host; MCP_PUBLIC_URL fixes it when a custom domain needs it.
export function publicBase(req: express.Request) {
  const fixed = process.env.MCP_PUBLIC_URL?.replace(/\/+$/, '');
  return fixed || `${req.protocol}://${req.get('host')}`;
}
export const mcpUrl = (req: express.Request) => `${publicBase(req)}/mcp`;

const token = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`;
const hostOf = (uri: string) => {
  const u = new URL(uri);
  return u.protocol === 'https:' || u.protocol === 'http:' ? u.host : u.protocol.slice(0, -1);
};
// https, a loopback http address (Claude Code, Cursor) or an app's own scheme (RFC 8252).
function allowedRedirect(uri: string) {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  return !['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:'].includes(u.protocol);
}

const clients: OAuthRegisteredClientsStore = {
  async getClient(clientId) {
    const row = (
      await pool.query(
        'SELECT client_id,secret_hash,metadata FROM oauth_clients WHERE client_id=$1',
        [clientId],
      )
    ).rows[0];
    if (!row) return undefined;
    // The store keeps only the secret's hash; requests carry it hashed too (see hashSecret).
    return {
      ...row.metadata,
      client_id: row.client_id,
      ...(row.secret_hash ? { client_secret: row.secret_hash } : {}),
    };
  },
  async registerClient(client) {
    if (!client.redirect_uris.length || !client.redirect_uris.every(allowedRedirect))
      throw new InvalidClientMetadataError('redirect_uris must use https or a loopback address');
    const info = client as OAuthClientInformationFull;
    const { client_secret, client_id, ...metadata } = info;
    metadata.client_name = (metadata.client_name || '').slice(0, 120);
    await pool.query('INSERT INTO oauth_clients(client_id,secret_hash,metadata) VALUES($1,$2,$3)', [
      client_id,
      client_secret ? digest(client_secret) : null,
      metadata,
    ]);
    return info;
  },
};
// Token and revocation requests send the plain secret; compare it as the stored hash.
const hashSecret: express.RequestHandler = (req, _res, next) => {
  if (typeof req.body?.client_secret === 'string')
    req.body.client_secret = digest(req.body.client_secret);
  next();
};

// Who may still use a grant: the same active person, password unchanged, admin of that branch
// (or the owner, for a grant over every branch).
async function liveGrant(grantId: string) {
  const g = (
    await pool.query(
      `SELECT g.*,u.role,u.branch_id AS user_branch,u.active AS user_active,u.deleted_at,
         u.auth_version AS current_version,b.active AS branch_active
       FROM oauth_grants g JOIN users u ON u.id=g.user_id LEFT JOIN branches b ON b.id=g.branch_id
       WHERE g.id=$1`,
      [grantId],
    )
  ).rows[0];
  if (
    !g ||
    g.revoked_at ||
    !g.user_active ||
    g.deleted_at ||
    g.current_version !== g.auth_version ||
    g.role === 'employee' ||
    (g.branch_id === null
      ? g.role !== 'superadmin'
      : (g.role !== 'superadmin' && g.user_branch !== g.branch_id) || !g.branch_active)
  )
    return null;
  return g;
}

async function issueTokens(grantId: string, scopes: string[]): Promise<OAuthTokens> {
  const access = token('mst_at'),
    refresh = token('mst_rt');
  await pool.query(
    `INSERT INTO oauth_tokens(token_hash,grant_id,kind,expires_at) VALUES
       ($1,$3,'access',now()+make_interval(secs=>$4)),($2,$3,'refresh',now()+make_interval(days=>$5))`,
    [digest(access), digest(refresh), grantId, ACCESS_SECONDS, REFRESH_DAYS],
  );
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_SECONDS,
    refresh_token: refresh,
    scope: scopes.join(' '),
  };
}
async function revokeGrant(grantId: string) {
  await pool.query('UPDATE oauth_grants SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL', [
    grantId,
  ]);
}

// A code or refresh token presented again after its single use revokes its connection.
async function revokeUsed(table: 'oauth_codes' | 'oauth_tokens', key: string, value: string) {
  const used = (
    await pool.query(`SELECT grant_id FROM ${table} WHERE ${key}=$1 AND used_at IS NOT NULL`, [
      digest(value),
    ])
  ).rows[0];
  if (used) await revokeGrant(used.grant_id);
}

export const provider: OAuthServerProvider = {
  get clientsStore() {
    return clients;
  },
  // Rendered by the authorize route below, which knows the request (and so the public address).
  async authorize() {
    throw new Error('authorize is handled by the route');
  },
  async challengeForAuthorizationCode(client, code) {
    const row = (
      await pool.query(
        `SELECT c.code_challenge FROM oauth_codes c JOIN oauth_grants g ON g.id=c.grant_id
         WHERE c.code_hash=$1 AND g.client_id=$2`,
        [digest(code), client.client_id],
      )
    ).rows[0];
    if (!row) throw new InvalidGrantError('Invalid authorization code');
    return row.code_challenge;
  },
  async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
    const row = (
      await pool.query(
        `UPDATE oauth_codes c SET used_at=now() FROM oauth_grants g
         WHERE c.code_hash=$1 AND c.used_at IS NULL AND g.id=c.grant_id AND g.client_id=$2
         RETURNING c.expires_at,c.redirect_uri,g.id AS grant_id,g.resource,g.scopes`,
        [digest(code), client.client_id],
      )
    ).rows[0];
    if (!row) {
      // A code used twice may have been stolen: the whole connection stops working.
      await revokeUsed('oauth_codes', 'code_hash', code);
      throw new InvalidGrantError('Invalid authorization code');
    }
    if (row.expires_at < new Date()) throw new InvalidGrantError('Authorization code expired');
    if (redirectUri && redirectUri !== row.redirect_uri)
      throw new InvalidGrantError('redirect_uri does not match');
    if (resource && resource.href.replace(/\/$/, '') !== row.resource)
      throw new InvalidTargetError('Unknown resource');
    if (!(await liveGrant(row.grant_id))) throw new InvalidGrantError('Access was revoked');
    return issueTokens(row.grant_id, row.scopes);
  },
  async exchangeRefreshToken(client, refreshToken, _scopes, resource) {
    const row = (
      await pool.query(
        `UPDATE oauth_tokens t SET used_at=now() FROM oauth_grants g
         WHERE t.token_hash=$1 AND t.kind='refresh' AND t.used_at IS NULL
           AND g.id=t.grant_id AND g.client_id=$2
         RETURNING t.expires_at,g.id AS grant_id,g.resource,g.scopes`,
        [digest(refreshToken), client.client_id],
      )
    ).rows[0];
    if (!row) {
      // Refresh tokens rotate; an old one coming back means a copy exists somewhere else.
      await revokeUsed('oauth_tokens', 'token_hash', refreshToken);
      throw new InvalidGrantError('Invalid refresh token');
    }
    if (row.expires_at < new Date()) throw new InvalidGrantError('Refresh token expired');
    if (resource && resource.href.replace(/\/$/, '') !== row.resource)
      throw new InvalidTargetError('Unknown resource');
    if (!(await liveGrant(row.grant_id))) throw new InvalidGrantError('Access was revoked');
    return issueTokens(row.grant_id, row.scopes);
  },
  async verifyAccessToken(accessToken) {
    const row = (
      await pool.query(
        `SELECT t.grant_id,t.expires_at FROM oauth_tokens t
         WHERE t.token_hash=$1 AND t.kind='access' AND t.expires_at>now()`,
        [digest(accessToken)],
      )
    ).rows[0];
    if (!row) throw new InvalidTokenError('Invalid or expired token');
    const g = await liveGrant(row.grant_id);
    if (!g) throw new InvalidTokenError('Access was revoked');
    // At most one write every five minutes per connection, only to show "last used".
    await pool.query(
      "UPDATE oauth_grants SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at<now()-interval '5 minutes')",
      [g.id],
    );
    return {
      token: accessToken,
      clientId: g.client_id,
      scopes: g.scopes,
      expiresAt: Math.floor(row.expires_at.getTime() / 1000),
      resource: new URL(g.resource),
      extra: { grantId: g.id, userId: g.user_id, branchId: g.branch_id, client: g.client_name },
    } satisfies AuthInfo;
  },
  async revokeToken(client, request) {
    const row = (
      await pool.query(
        `SELECT g.id FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id
         WHERE t.token_hash=$1 AND g.client_id=$2`,
        [digest(request.token), client.client_id],
      )
    ).rows[0];
    if (row) await revokeGrant(row.id);
  },
};

// Protects /mcp: a valid access token for this very address, or 401 with where to sign in.
export const requireToken: express.RequestHandler = async (req, res, next) => {
  const challenge = (error: string, message: string) =>
    `Bearer error="${error}", error_description="${message}", scope="${SCOPE}", resource_metadata="${publicBase(req)}/.well-known/oauth-protected-resource/mcp"`;
  try {
    const [type, value] = (req.headers.authorization || '').split(' ');
    if (type?.toLowerCase() !== 'bearer' || !value)
      throw new InvalidTokenError('Missing Authorization header');
    const auth = await provider.verifyAccessToken(value);
    if (auth.resource?.href.replace(/\/$/, '') !== mcpUrl(req))
      throw new InvalidTokenError('Token was not issued for this resource');
    if (!auth.scopes.includes(SCOPE)) throw new InvalidTokenError('Insufficient scope');
    (req as any).auth = auth;
    next();
  } catch (error) {
    if (error instanceof OAuthError) {
      res.set('WWW-Authenticate', challenge(error.errorCode, error.message));
      res.status(401).json(error.toResponseObject());
    } else next(error);
  }
};

// ---------- Sign-in and consent pages ----------
const esc = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
function page(
  res: express.Response,
  status: number,
  title: string,
  body: string,
  redirectUri?: string,
) {
  const nonce = randomBytes(16).toString('base64');
  let target = '';
  if (redirectUri) {
    const u = new URL(redirectUri);
    target = u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : u.protocol;
  }
  // The form posts here and the answer redirects to the assistant: form-action must allow both.
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self'; form-action 'self' ${target}; frame-ancestors 'none'; base-uri 'none'`,
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res
    .status(status)
    .type('html')
    .send(
      `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Mostrador</title><style nonce="${nonce}">${css}</style></head><body><main><p class="brand">Mostrador <b>2.0</b></p>${body}</main></body></html>`,
    );
}
const css = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7f9;font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#243042;padding:16px}main{width:100%;max-width:420px;background:#fff;border:1px solid #e8edf1;border-radius:18px;padding:28px;box-shadow:0 6px 20px #0f172a0d}.brand{margin:0 0 18px;font-weight:800;font-size:17px}.brand b{color:#059669;font-size:12px}h1{font-size:20px;margin:0 0 8px}p{color:#5b6677;margin:0 0 16px}label{display:block;font-size:13px;font-weight:600;margin:0 0 14px;color:#475569}input,select{display:block;width:100%;margin-top:6px;height:44px;border:1px solid #dce2e8;border-radius:10px;padding:0 12px;font:inherit;background:#fff;color:#243042}button{width:100%;height:46px;border:0;border-radius:10px;font:inherit;font-weight:700;cursor:pointer}.go{background:#059669;color:#fff;margin-top:6px}.no{background:transparent;color:#5b6677;margin-top:6px}.app{display:flex;gap:10px;align-items:center;background:#ecfdf5;border-radius:12px;padding:12px 14px;margin:0 0 18px;color:#065f46}.app small{display:block;color:#047857}ul{margin:0 0 18px;padding-left:20px;color:#5b6677}li{margin:3px 0}.error{background:#fef2f2;color:#b91c1c;border-radius:10px;padding:10px 12px;margin:0 0 16px;font-size:14px}.fine{font-size:12px;color:#8d97a7;margin:12px 0 0}`;
const appBox = (r: any) =>
  `<div class="app"><div><strong>${esc(r.client_name)}</strong><small>Regresará a ${esc(hostOf(r.redirect_uri))}</small></div></div>`;
function loginPage(res: express.Response, requestId: string, r: any, error = '') {
  page(
    res,
    error ? 401 : 200,
    'Conectar una IA',
    `<h1>Conectar una IA con Mostrador</h1>${appBox(r)}<p>Inicia sesión con tu cuenta de administrador para autorizar la consulta.</p>${error ? `<div class="error" role="alert">${esc(error)}</div>` : ''}<form method="post" action="/api/oauth/login"><input type="hidden" name="request" value="${esc(requestId)}"><label>Usuario<input name="username" autocomplete="username" required maxlength="100" autofocus></label><label>Contraseña<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label><button class="go" name="action" value="login">Continuar</button><button class="no" name="action" value="deny" formnovalidate>Cancelar</button></form>`,
    r.redirect_uri,
  );
}
function consentPage(res: express.Response, requestId: string, r: any, accounts: any[]) {
  const choice =
    accounts.length === 1
      ? `<p>${accounts[0].branch_id ? 'Sucursal' : 'Sucursales'}: <strong>${esc(accounts[0].branch_name)}</strong></p><input type="hidden" name="account" value="0">`
      : `<label>Sucursal que podrá consultar<select name="account">${accounts.map((a, i) => `<option value="${i}">${esc(a.branch_name)}</option>`).join('')}</select></label>`;
  page(
    res,
    200,
    'Autorizar acceso',
    `<h1>¿Autorizar el acceso?</h1>${appBox(r)}<p>Podrá <strong>leer</strong> la información de ${accounts.length === 1 && !accounts[0].branch_id ? 'cada sucursal que le pidas' : 'la sucursal'}:</p><ul><li>Ventas, cortes y diferencias</li><li>Gastos a proveedores y cajas</li><li>Asistencia, faltas, tareas y faltantes</li><li>La bitácora de operaciones</li></ul><p>No podrá registrar, cambiar ni borrar nada. Puedes quitarle el acceso cuando quieras en <strong>Configuración › Conexiones con IA</strong>.</p><form method="post" action="/api/oauth/consent"><input type="hidden" name="request" value="${esc(requestId)}">${choice}<button class="go" name="action" value="allow">Autorizar</button><button class="no" name="action" value="deny">Cancelar</button></form>`,
    r.redirect_uri,
  );
}
function endPage(res: express.Response, status: number, message: string) {
  page(
    res,
    status,
    'Conectar una IA',
    `<h1>No se pudo continuar</h1><p>${esc(message)}</p><p class="fine">Vuelve a conectar Mostrador desde tu aplicación de IA.</p>`,
  );
}
function backTo(redirectUri: string, params: Record<string, string | undefined | null>) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.href;
}
async function pending(requestId: unknown) {
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(requestId)) return null;
  return (
    await pool.query(
      `SELECT r.*,coalesce(nullif(c.metadata->>'client_name',''),'Aplicación sin nombre') AS client_name
       FROM oauth_requests r JOIN oauth_clients c ON c.client_id=r.client_id
       WHERE r.request_hash=$1 AND r.finished_at IS NULL AND r.expires_at>now()`,
      [digest(requestId)],
    )
  ).rows[0];
}
const expired = 'La solicitud venció o ya se usó.';

export const oauth = express.Router();
const loginLimit = ['development', 'test'].includes(process.env.NODE_ENV || '') ? 300 : 30;

// Discovery documents (RFC 9728 and RFC 8414), built from the address the assistant used.
const cors: express.RequestHandler = (_req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
};
const resourceMetadata: express.RequestHandler = (req, res) => {
  res.json({
    resource: mcpUrl(req),
    authorization_servers: [publicBase(req)],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Mostrador',
  });
};
const serverMetadata: express.RequestHandler = (req, res) => {
  const base = publicBase(req);
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/api/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    revocation_endpoint: `${base}/api/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
    revocation_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
    scopes_supported: [SCOPE],
  });
};
oauth.get('/.well-known/oauth-protected-resource', cors, resourceMetadata);
oauth.get('/.well-known/oauth-protected-resource/mcp', cors, resourceMetadata);
oauth.get('/.well-known/oauth-authorization-server', cors, serverMetadata);
oauth.get('/.well-known/openid-configuration', cors, serverMetadata);
oauth.use(
  '/api/oauth/register',
  clientRegistrationHandler({ clientsStore: clients, clientSecretExpirySeconds: 0 }),
);
oauth.use(
  '/api/oauth/token',
  express.urlencoded({ extended: false }),
  hashSecret,
  tokenHandler({ provider }),
);
oauth.use(
  '/api/oauth/revoke',
  express.urlencoded({ extended: false }),
  hashSecret,
  revocationHandler({ provider }),
);
// The SDK checks the client, its redirect address and PKCE; this provider then shows the sign-in.
oauth.use(
  '/api/oauth/authorize',
  (req, _res, next) => {
    (req as any).mcpResource = mcpUrl(req);
    next();
  },
  authorizationHandler({
    provider: {
      ...provider,
      clientsStore: clients,
      async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res) {
        const resource = (res.req as any).mcpResource as string;
        if (params.resource && params.resource.href.replace(/\/$/, '') !== resource)
          throw new InvalidTargetError('Unknown resource');
        const requestId = randomBytes(32).toString('base64url');
        const r = {
          redirect_uri: params.redirectUri,
          client_name: client.client_name || 'Aplicación sin nombre',
        };
        await pool.query(
          `INSERT INTO oauth_requests(request_hash,client_id,redirect_uri,code_challenge,state,scopes,resource,expires_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,now()+make_interval(mins=>$8))`,
          [
            digest(requestId),
            client.client_id,
            params.redirectUri,
            params.codeChallenge,
            params.state ?? null,
            [SCOPE],
            resource,
            REQUEST_MINUTES,
          ],
        );
        loginPage(res, requestId, r);
      },
    } as OAuthServerProvider,
  }),
);
const form = express.urlencoded({ extended: false, limit: '8kb' });
oauth.post(
  '/api/oauth/login',
  rateLimit({
    windowMs: 15 * 60_000,
    limit: loginLimit,
    standardHeaders: true,
    legacyHeaders: false,
  }),
  form,
  async (req, res) => {
    const r = await pending(req.body.request);
    if (!r) return endPage(res, 400, expired);
    if (req.body.action === 'deny') return deny(res, r);
    const username = String(req.body.username || '').slice(0, 100),
      password = String(req.body.password || '').slice(0, 256);
    let users: User[];
    try {
      assert(username && password, 'INVALID_CREDENTIALS', 'Escribe tu usuario y contraseña.', 401);
      users = await passwordAccounts(username, password);
    } catch {
      await recordFailedLogin(username).catch(() => undefined);
      return loginPage(res, req.body.request, r, 'Usuario o contraseña incorrectos.');
    }
    const admins = users.filter((u) => u.role !== 'employee');
    if (!admins.length)
      return loginPage(res, req.body.request, r, 'Solo un administrador puede conectar una IA.');
    const owner = admins.find((u) => u.role === 'superadmin');
    const branches = (
      await pool.query(
        owner
          ? 'SELECT id,name FROM branches WHERE active ORDER BY name'
          : 'SELECT id,name FROM branches WHERE active AND id=ANY($1::uuid[]) ORDER BY name',
        owner ? [] : [admins.map((u) => u.branch_id)],
      )
    ).rows;
    // The owner's connection covers every active branch; the assistant picks one per question.
    const accounts = owner
      ? branches.length
        ? [
            {
              user_id: owner.id,
              branch_id: null,
              branch_name: `Todas (${branches.map((b) => b.name).join(', ')})`,
            },
          ]
        : []
      : branches.map((b) => ({
          user_id: admins.find((u) => u.branch_id === b.id)!.id,
          branch_id: b.id,
          branch_name: b.name,
        }));
    if (!accounts.length)
      return loginPage(res, req.body.request, r, 'Tu cuenta no tiene una sucursal activa.');
    await pool.query('UPDATE oauth_requests SET accounts=$2 WHERE request_hash=$1', [
      r.request_hash,
      JSON.stringify(accounts),
    ]);
    consentPage(res, req.body.request, r, accounts);
  },
);
async function deny(res: express.Response, r: any) {
  await pool.query('UPDATE oauth_requests SET finished_at=now() WHERE request_hash=$1', [
    r.request_hash,
  ]);
  res.redirect(
    302,
    backTo(r.redirect_uri, {
      error: 'access_denied',
      error_description: 'La persona canceló la conexión.',
      state: r.state,
    }),
  );
}
oauth.post('/api/oauth/consent', form, async (req, res) => {
  const r = await pending(req.body.request);
  if (!r || !r.accounts) return endPage(res, 400, expired);
  if (req.body.action !== 'allow') return deny(res, r);
  const account = r.accounts[Number(req.body.account)];
  if (!/^\d{1,3}$/.test(String(req.body.account)) || !account)
    return endPage(res, 400, 'Elige una sucursal.');
  // Single use: a second submission of the same page finds the request already finished.
  const claimed = await pool.query(
    'UPDATE oauth_requests SET finished_at=now() WHERE request_hash=$1 AND finished_at IS NULL RETURNING 1',
    [r.request_hash],
  );
  if (!claimed.rowCount) return endPage(res, 400, expired);
  const user = (
    await pool.query('SELECT * FROM users WHERE id=$1 AND active AND deleted_at IS NULL', [
      account.user_id,
    ])
  ).rows[0];
  if (!user) return endPage(res, 403, 'Tu cuenta ya no está activa.');
  const grantId = randomUUID(),
    code = randomBytes(32).toString('base64url');
  const branches = await auditBranches(account.branch_id);
  if (!branches.length) return endPage(res, 403, 'No hay sucursales activas.');
  await transaction(branches[0], async (db) => {
    await db.query(
      `INSERT INTO oauth_grants(id,client_id,client_name,redirect_uri,user_id,branch_id,auth_version,scopes,resource)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        grantId,
        r.client_id,
        r.client_name,
        r.redirect_uri,
        user.id,
        account.branch_id,
        user.auth_version,
        r.scopes,
        r.resource,
      ],
    );
    await db.query(
      `INSERT INTO oauth_codes(code_hash,grant_id,code_challenge,redirect_uri,expires_at)
       VALUES($1,$2,$3,$4,now()+make_interval(mins=>$5))`,
      [digest(code), grantId, r.code_challenge, r.redirect_uri, CODE_MINUTES],
    );
    await auditIn(db, branches, user.id, 'mcp.authorize', {
      client: r.client_name,
      destination: hostOf(r.redirect_uri),
      all_branches: !account.branch_id,
    });
  });
  res.redirect(302, backTo(r.redirect_uri, { code, state: r.state }));
});

// A grant over every branch leaves its trace in the audit log of each active branch.
export async function auditBranches(branchId: string | null) {
  if (branchId) return [branchId];
  return (await pool.query('SELECT id FROM branches WHERE active ORDER BY name')).rows.map(
    (b) => b.id as string,
  );
}
export async function auditIn(
  db: import('pg').PoolClient,
  branches: string[],
  actor: string,
  action: string,
  payload: Record<string, unknown>,
) {
  for (const branch of branches) {
    await db.query("SELECT set_config('app.branch_id',$1,true)", [branch]);
    await writeAudit(db, branch, actor, action, payload);
  }
}

// ---------- Configuración › Conexiones con IA ----------
// The owner sees every connection of the branch; an administrator, the ones they authorized.
oauth.get('/api/v1/ai-connections', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, z.string().optional().parse(req.query.branch_id), true);
  const rows = (
    await pool.query(
      `SELECT g.id,g.client_name,g.redirect_uri,g.branch_id,g.created_at,g.last_used_at,g.revoked_at,
         u.name AS user_name,g.user_id
       FROM oauth_grants g JOIN users u ON u.id=g.user_id
       WHERE (g.branch_id=$1 OR g.branch_id IS NULL) AND ($2::uuid IS NULL OR g.user_id=$2)
       ORDER BY g.revoked_at IS NOT NULL, g.created_at DESC LIMIT 100`,
      [b.id, user.role === 'superadmin' ? null : user.id],
    )
  ).rows;
  const live = await Promise.all(rows.map((g) => (g.revoked_at ? null : liveGrant(g.id))));
  res.json({
    mcp_url: mcpUrl(req),
    connections: rows.map(({ redirect_uri, branch_id, ...g }, i) => ({
      ...g,
      all_branches: branch_id === null,
      destination: hostOf(redirect_uri),
      active: !!live[i],
    })),
  });
});
oauth.post('/api/v1/ai-connections/:id/revoke', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const id = z.uuid().parse(req.params.id);
  const g = (await pool.query('SELECT * FROM oauth_grants WHERE id=$1', [id])).rows[0];
  assert(g, 'NOT_FOUND', 'Conexión no encontrada.', 404);
  assert(
    user.role === 'superadmin' || (g.user_id === user.id && g.branch_id === user.branch_id),
    'FORBIDDEN',
    'Solo el dueño o quien la autorizó puede desconectarla.',
    403,
  );
  const branches = await auditBranches(g.branch_id);
  await transaction(branches[0] ?? '', async (db) => {
    const done = await db.query(
      'UPDATE oauth_grants SET revoked_at=now(),revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL',
      [id, user.id],
    );
    if (done.rowCount)
      await auditIn(db, branches, user.id, 'mcp.revoke', { client: g.client_name });
  });
  res.json({ ok: true });
});
