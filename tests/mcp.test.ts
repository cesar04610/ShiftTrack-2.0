import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
if (process.env.NODE_ENV === 'production' || !process.env.MIGRATION_DATABASE_URL)
  throw Error('Las pruebas requieren la base local de desarrollo.');
process.env.NODE_ENV = 'test';
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');

const sql = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const password = 'ShiftTrack-demo-2026!';
const redirect = 'http://127.0.0.1:9999/callback';
let server: ReturnType<typeof app.listen>, base: string, clientId: string;

before(async () => {
  await sql.connect();
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  await sql.end();
  await pool.end();
});

const form = (body: Record<string, string>) =>
  fetch(base + (body.path as string), {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(
      Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'path')),
    ),
  });
const tokenRequest = (body: Record<string, string>) =>
  form({ path: '/api/oauth/token', client_id: clientId, ...body });
async function rpc(accessToken: string, method: string, params: unknown = {}) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}
const call = async (accessToken: string, name: string, args: unknown = {}) =>
  (await rpc(accessToken, 'tools/call', { name, arguments: args })).body.result;
// The whole connection the way an assistant does it: authorize page, sign-in, consent, code.
async function authorize(username: string) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const page = await fetch(
    `${base}/api/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'estado-1',
      resource: `${base}/mcp`,
    })}`,
  );
  a.equal(page.status, 200);
  a.match(
    page.headers.get('content-security-policy')!,
    /form-action 'self' http:\/\/127\.0\.0\.1:9999/,
  );
  const html = await page.text();
  a.match(html, /IA de prueba/);
  const requestId = html.match(/name="request" value="([^"]+)"/)![1];
  const consent = await form({ path: '/api/oauth/login', request: requestId, username, password });
  return { verifier, requestId, consent };
}
async function connect(username = 'admin') {
  const { verifier, requestId, consent } = await authorize(username);
  a.equal(consent.status, 200);
  a.match(await consent.text(), /Sucursal Centro/);
  const done = await form({
    path: '/api/oauth/consent',
    request: requestId,
    account: '0',
    action: 'allow',
  });
  a.equal(done.status, 302);
  const back = new URL(done.headers.get('location')!);
  a.equal(back.origin + back.pathname, redirect);
  a.equal(back.searchParams.get('state'), 'estado-1');
  const code = back.searchParams.get('code')!;
  const issued = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirect,
  });
  a.equal(issued.status, 200);
  return { code, verifier, tokens: (await issued.json()) as any };
}

test('una IA se registra y descubre cómo autorizarse', async () => {
  const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
  a.equal(resource.resource, `${base}/mcp`);
  a.deepEqual(resource.authorization_servers, [base]);
  const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  a.equal(meta.issuer, base);
  a.equal(meta.authorization_endpoint, `${base}/api/oauth/authorize`);
  a.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  const unauthorized = await fetch(`${base}/mcp`, { method: 'POST' });
  a.equal(unauthorized.status, 401);
  a.match(
    unauthorized.headers.get('www-authenticate')!,
    new RegExp(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`),
  );
  const register = (body: unknown) =>
    fetch(`${base}/api/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  // Only https, a loopback address or an app's own scheme can receive codes.
  a.equal((await register({ redirect_uris: ['http://intruso.example/cb'] })).status, 400);
  const registered = await register({
    client_name: 'IA de prueba',
    redirect_uris: [redirect],
    token_endpoint_auth_method: 'none',
  });
  a.equal(registered.status, 201);
  clientId = (await registered.json()).client_id;
  const stored = (
    await sql.query('SELECT metadata FROM oauth_clients WHERE client_id=$1', [clientId])
  ).rows[0];
  a.equal(stored.metadata.client_name, 'IA de prueba');
});

test('solo un administrador con su contraseña autoriza, y lee únicamente su sucursal', async () => {
  const wrong = await authorize('admin');
  await wrong.consent.text();
  const bad = await form({
    path: '/api/oauth/login',
    request: wrong.requestId,
    username: 'admin',
    password: 'otra',
  });
  a.equal(bad.status, 401);
  a.match(await bad.text(), /incorrectos/);
  const employee = await form({
    path: '/api/oauth/login',
    request: wrong.requestId,
    username: 'ana',
    password,
  });
  a.equal(employee.status, 401);
  a.match(await employee.text(), /Solo un administrador/);
  // Cancelling sends the assistant back with access_denied.
  const cancel = await form({
    path: '/api/oauth/consent',
    request: wrong.requestId,
    action: 'deny',
  });
  a.equal(cancel.status, 302);
  a.equal(new URL(cancel.headers.get('location')!).searchParams.get('error'), 'access_denied');
  a.equal(
    (
      await form({
        path: '/api/oauth/consent',
        request: wrong.requestId,
        action: 'allow',
        account: '0',
      })
    ).status,
    400,
  );

  const { code, verifier, tokens } = await connect();
  a.match(tokens.access_token, /^mst_at_/);
  a.equal(tokens.token_type, 'Bearer');
  a.equal(tokens.scope, 'lectura');
  const init = await rpc(tokens.access_token, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'prueba', version: '1' },
  });
  a.equal(init.status, 200);
  a.equal(init.body.result.serverInfo.name, 'mostrador');
  a.match(init.body.result.instructions, /Sucursal Centro/);
  const tools = (await rpc(tokens.access_token, 'tools/list')).body.result.tools;
  a.deepEqual(tools.map((t: any) => t.name).sort(), [
    'auditoria',
    'caja_general',
    'caja_proveedores',
    'faltantes',
    'gastos_proveedores',
    'informacion_sucursal',
    'personal',
    'resumen_periodo',
    'tareas',
    'ventas_y_cortes',
  ]);
  a.ok(tools.every((t: any) => t.annotations.readOnlyHint === true));
  const info = JSON.parse(
    (await call(tokens.access_token, 'informacion_sucursal')).content[0].text,
  );
  a.equal(info.sucursal, 'Sucursal Centro');
  a.match(info.hoy, /^\d{4}-\d{2}-\d{2}$/);
  a.match(info.saldo_caja_general.efectivo, /^-?\$/);
  const summary = await call(tokens.access_token, 'resumen_periodo', {
    desde: info.hoy,
    hasta: info.hoy,
  });
  a.equal(summary.isError, undefined);
  const data = JSON.parse(summary.content[0].text);
  a.ok(Array.isArray(data.requiere_atencion));
  a.match(data.ventas.sales, /^-?\$/);
  const tooLong = await call(tokens.access_token, 'ventas_y_cortes', {
    desde: '2026-01-01',
    hasta: '2026-06-30',
  });
  a.equal(tooLong.isError, true);
  a.match(tooLong.content[0].text, /93 días/);
  // Every question is in the audit log of that branch, under the person who connected it.
  const logged = (
    await sql.query(
      `SELECT e.action,e.payload FROM audit_events e JOIN users u ON u.id=e.actor_user_id
       WHERE u.username='admin' AND e.action LIKE 'mcp.%' ORDER BY e.received_at DESC LIMIT 3`,
    )
  ).rows;
  a.ok(logged.some((e) => e.action === 'mcp.query' && e.payload.tool === 'Resumen del periodo'));

  // A code works once; showing it again revokes the connection it opened.
  const replay = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
  });
  a.equal(replay.status, 400);
  a.equal((await rpc(tokens.access_token, 'tools/list')).status, 401);
});

test('el token se renueva rotando y la conexión se quita desde Configuración', async () => {
  const { tokens } = await connect();
  const renewed = await tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
  });
  a.equal(renewed.status, 200);
  const next = (await renewed.json()) as any;
  a.notEqual(next.access_token, tokens.access_token);
  a.equal((await rpc(next.access_token, 'tools/list')).status, 200);

  const session = async (username: string) =>
    (
      await (
        await fetch(`${base}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        })
      ).json()
    ).access_token as string;
  const api = (path: string, token: string, body?: unknown) =>
    fetch(`${base}/api/v1${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  const employee = await session('ana');
  a.equal((await api('/ai-connections', employee)).status, 403);
  const adminToken = await session('admin');
  const list = (await (await api('/ai-connections', adminToken)).json()) as any;
  a.equal(list.mcp_url, `${base}/mcp`);
  const live = list.connections.filter((c: any) => c.active);
  a.equal(live.length, 1);
  a.equal(live[0].client_name, 'IA de prueba');
  a.equal(live[0].destination, '127.0.0.1:9999');
  a.equal((await api(`/ai-connections/${live[0].id}/revoke`, adminToken, {})).status, 200);
  a.equal((await rpc(next.access_token, 'tools/list')).status, 401);
  const refused = await tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: next.refresh_token,
  });
  a.equal(refused.status, 400);
  const after = (await (await api('/ai-connections', adminToken)).json()) as any;
  a.equal(after.connections.filter((c: any) => c.active).length, 0);
  a.ok(
    (
      await sql.query(
        "SELECT 1 FROM audit_events e JOIN users u ON u.id=e.actor_user_id WHERE u.username='admin' AND e.action='mcp.revoke'",
      )
    ).rowCount,
  );
});

test('un refresh token usado dos veces corta la conexión', async () => {
  const { tokens } = await connect();
  a.equal(
    (await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))
      .status,
    200,
  );
  a.equal(
    (await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))
      .status,
    400,
  );
  const grant = (
    await sql.query(
      `SELECT g.revoked_at FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id WHERE t.token_hash=$1`,
      [createHash('sha256').update(tokens.refresh_token).digest('hex')],
    )
  ).rows[0];
  a.ok(grant.revoked_at);
});

test('la conexión del dueño lee cualquier sucursal que se le pida en la pregunta', async () => {
  const { tokens } = await connect('cesar');
  const tools = (await rpc(tokens.access_token, 'tools/list')).body.result.tools;
  a.ok(tools.every((t: any) => t.inputSchema.properties.sucursal));
  const init = await rpc(tokens.access_token, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'prueba', version: '1' },
  });
  a.match(init.body.result.instructions, /sucursales de Mostrador/);
  // Without a branch, the overview lists every branch; the other tools ask which one.
  const all = JSON.parse((await call(tokens.access_token, 'informacion_sucursal')).content[0].text);
  a.ok(all.sucursales.some((b: any) => b.sucursal === 'Sucursal Centro'));
  a.ok(all.sucursales.length > 1);
  const missing = await call(tokens.access_token, 'ventas_y_cortes', {
    desde: '2026-11-01',
    hasta: '2026-11-07',
  });
  a.equal(missing.isError, true);
  a.match(missing.content[0].text, /Indica la sucursal/);
  // Case and accents do not matter; an unknown name gets the list back.
  const centro = await call(tokens.access_token, 'informacion_sucursal', {
    sucursal: 'SUCURSAL CENTRO',
  });
  a.equal(JSON.parse(centro.content[0].text).sucursal, 'Sucursal Centro');
  const unknown = await call(tokens.access_token, 'resumen_periodo', {
    sucursal: 'Inexistente',
    desde: '2026-11-01',
    hasta: '2026-11-07',
  });
  a.equal(unknown.isError, true);
  a.match(unknown.content[0].text, /Disponibles: .*Sucursal Centro/);
  const logged = (
    await sql.query(
      `SELECT b.name FROM audit_events e JOIN branches b ON b.id=e.branch_id JOIN users u ON u.id=e.actor_user_id
       WHERE u.username='cesar' AND e.action='mcp.query' AND e.payload->>'sucursal'='SUCURSAL CENTRO'`,
    )
  ).rows;
  a.deepEqual(
    logged.map((r) => r.name),
    ['Sucursal Centro'],
  );
  // An administrator's connection keeps reading only their branch.
  const { tokens: own } = await connect('admin');
  const other = (
    await sql.query("SELECT name FROM branches WHERE active AND name<>'Sucursal Centro' LIMIT 1")
  ).rows[0].name;
  const refused = await call(own.access_token, 'informacion_sucursal', { sucursal: other });
  a.equal(refused.isError, true);
  a.match(refused.content[0].text, /solo puede consultar la sucursal Sucursal Centro/);
});
