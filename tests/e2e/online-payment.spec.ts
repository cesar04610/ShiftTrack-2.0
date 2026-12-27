import { test, expect, devices, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { sicarFile, sicarRow } from '../xls-fixture';

// Necesita que el servidor apunte a este Clip de mentira: CLIP_API_KEY y CLIP_API_SECRET con
// cualquier valor y CLIP_API_URL=http://127.0.0.1:8099 (así lo arranca scripts/ci-e2e.sh).
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
const shot = (page: Page, name: string) =>
  process.env.SHOTS
    ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })
    : undefined;

test('pago en línea: el cliente paga en Clip, la tienda lo entrega sin cobrar', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const checkouts = new Map<string, { status: string; body: any }>();
  const clip = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const id = req.url!.split('/').at(-1)!,
      found = checkouts.get(id);
    if (req.url!.startsWith('/pagar/')) {
      // El cliente escribe su tarjeta en la página de Clip y vuelve.
      found!.status = 'CHECKOUT_COMPLETED';
      const back = new URL(found!.body.redirection_url.success);
      const base = new URL(process.env.E2E_BASE_URL || 'http://127.0.0.1:5174');
      return res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(`<a href="${base.origin}${back.pathname}${back.search}">Pagar</a>`);
    }
    if (req.method === 'POST') {
      const made = randomUUID();
      checkouts.set(made, { status: 'CHECKOUT_CREATED', body: JSON.parse(raw) });
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          payment_request_id: made,
          payment_request_url: `http://127.0.0.1:8099/pagar/${made}`,
        }),
      );
    }
    res
      .writeHead(found ? 200 : 404, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ status: found?.status, amount: found?.body.amount, currency: 'MXN' }));
  }).listen(8099, '127.0.0.1');
  try {
    const suffix = randomUUID().slice(0, 8);
    const login = await page.request.post(`${api}/api/v1/auth/login`, {
      data: { username: 'cesar', password },
    });
    const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
    const post = async (path: string, data: object) => {
      const r = await page.request.post(`${api}/api/v1${path}`, { headers, data });
      expect(r.ok(), await r.text()).toBeTruthy();
      return r.json();
    };
    const branch = await post('/branches', {
      name: `Clip ${suffix}`,
      register_count: 2,
      supplier_register: 2,
    });
    await post('/users', {
      username: `clip-${suffix}`,
      name: `Cajera ${suffix}`,
      role: 'employee',
      branch_id: branch.id,
      password,
    });
    const upload = async (query: string) => {
      const r = await page.request.post(
        `${api}/api/v1/products/import?branch_id=${branch.id}&stock=1&${query}`,
        {
          headers: { ...headers, 'Content-Type': 'application/vnd.ms-excel' },
          data: sicarFile([
            sicarRow('750202', '', 'LECHE ALPURA ENTERA 1 LT', '31.000000').map((v, i) =>
              i === 14 ? '8.0000' : v,
            ),
          ]),
        },
      );
      expect(r.ok(), await r.text()).toBeTruthy();
      return r.json();
    };
    const { preview_hash } = await upload('mode=preview');
    await upload(`mode=confirm&operation_id=${randomUUID()}&preview_hash=${preview_hash}`);
    const slug = `clip-${suffix}`;
    await post('/orders/settings', {
      branch_id: branch.id,
      enabled: true,
      slug,
      phone: '6141234567',
      colonies: [{ name: 'Centro', fee_cents: 2000 }],
      min_order_cents: 0,
      opens: '00:00',
      closes: '23:59',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      card: true,
      online: true,
      excluded_words: 'cerveza',
      privacy_notice: 'Prueba.',
    });

    const home = await (await browser.newContext({ ...phone })).newPage();
    await home.goto(`/pedir/${slug}`);
    await home.getByLabel('¿Qué necesitas?').fill('una leche');
    await home.getByRole('button', { name: 'Buscar' }).click();
    await home.getByRole('button', { name: 'Agregar LECHE ALPURA ENTERA 1 LT' }).click();
    await home.getByRole('button', { name: /Ver mi pedido/ }).click();
    await home.getByRole('radio', { name: 'Paso a recogerlo' }).check();
    await home.getByLabel('Tu nombre').fill('María Pérez');
    await home.getByLabel('Teléfono (10 dígitos)').fill('614 555 0102');
    await home.getByRole('radio', { name: 'En línea' }).check();
    await shot(home, 'pago-1-elegir');
    await home.getByRole('button', { name: 'Enviar pedido y pagar' }).click();
    await home.getByRole('link', { name: 'Pagar' }).click();
    await expect(home.getByText('Pagado en línea')).toBeVisible({ timeout: 30_000 });
    await expect(home.getByRole('button', { name: 'Cancelar pedido' })).toHaveCount(0);
    expect(new URL(home.url()).search).toBe('');
    await shot(home, 'pago-2-pagado');

    const store = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await store.goto('/');
    await store.getByLabel('Usuario', { exact: true }).fill(`clip-${suffix}`);
    await store.getByLabel('Contraseña', { exact: true }).fill(password);
    await store.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await store.getByLabel('Selecciona tu caja', { exact: true }).selectOption('1');
    await store.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
    await store
      .locator('.order-banner')
      .getByRole('button', { name: 'Ver' })
      .click({ timeout: 25_000 });
    await store.getByRole('button', { name: /#1 María Pérez.*Pagado en línea/ }).click();
    const detail = store.getByRole('dialog', { name: /Pedido #1/ });
    await detail.getByRole('button', { name: 'Aceptar y preparar' }).click();
    await detail.getByRole('button', { name: 'Ya está listo' }).click();
    await expect(detail.getByText('Ya está pagado en línea: no cobres nada.')).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Recibí el efectivo' })).toHaveCount(0);
    await shot(store, 'pago-3-entregar');
    await detail.getByRole('button', { name: 'Entregado, ya estaba pagado' }).click();
    await expect(detail).toHaveCount(0);
    await expect(home.getByRole('heading', { name: 'Pedido entregado' })).toBeVisible({
      timeout: 20_000,
    });
  } finally {
    clip.closeAllConnections();
    clip.close();
  }
});
