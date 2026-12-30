import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
const shot = (page: Page, name: string) =>
  process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined;
const poster = async (name: string, text: string, color: string) => ({
  name: `${name}.png`,
  mimeType: 'image/png',
  buffer: await sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
      <rect width="1920" height="1080" fill="${color}"/>
      <text x="960" y="600" font-size="190" font-family="sans-serif" font-weight="bold" fill="#fff" text-anchor="middle">${text}</text>
    </svg>`),
  )
    .png()
    .toBuffer(),
});

test('promociones: vincular la televisión, pasar las imágenes y cambiarlas desde Mostrador', async ({
  page,
  browser,
}) => {
  const suffix = randomUUID().slice(0, 8),
    username = `promo-${suffix}`;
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
    name: `Promos ${suffix}`,
    register_count: 1,
    supplier_register: 1,
  });
  await post('/users', { username, name: 'Jefa', role: 'admin', branch_id: branch.id, password });

  const slug = `promos-${suffix}`;
  const product = await post('/products', {
    branch_id: branch.id,
    operation_id: randomUUID(),
    product: {
      clave: '7501',
      description: 'Cola lata',
      price_cents: 1800,
      cost_mills: 0,
      bulk: false,
      vat: false,
      ieps: false,
      pack_pieces: 1,
      cost_per_pack: false,
    },
  });
  await post('/orders/settings', {
    branch_id: branch.id,
    enabled: true,
    slug,
    phone: '6141234567',
    colonies: [{ name: 'Centro', fee_cents: 0 }],
    min_order_cents: 0,
    opens: '00:00',
    closes: '23:59',
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    card: false,
    excluded_words: '',
    privacy_notice: 'Solo para entregar tu pedido.',
  });
  // What a customer sends from the store's page.
  let customers = 0;
  const place = async (customer_name: string) => {
    await post(`/public/${slug}/orders`, {
      token: randomBytes(32).toString('base64url'),
      items: [{ product_id: product.id, quantity_milli: 1000 }],
      total_cents: 1800,
      customer_name,
      phone: `614000${2000 + customers++}`,
      colony: 'Centro',
      street: 'Calle 5a',
      house_number: '12',
      reference: '',
      note: '',
      payment: 'cash',
      pays_with_cents: null,
    });
    const { orders } = await (
      await page.request.get(`${api}/api/v1/orders?branch_id=${branch.id}`, { headers })
    ).json();
    return orders.at(-1);
  };

  // The television: its own browser, with a clock that runs faster than waiting for real.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await context.newPage();
  await tv.clock.install();
  await tv.addInitScript(() => {
    (window as any).notes = 0;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when) {
      (window as any).notes++;
      start.call(this, when);
    };
  });
  const failures: string[] = [];
  tv.on('pageerror', (e) => failures.push(e.message));
  await tv.goto('/tv');
  const code = tv.locator('#notice strong');
  await expect(code).toHaveText(/^\d{3} \d{3}$/);
  await shot(tv, 'tv-codigo');

  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByRole('button', { name: 'Promociones', exact: true }).click();
  await page.getByLabel('Código de la televisión').fill((await code.textContent())!);
  await page.getByLabel('Nombre', { exact: true }).fill('Entrada');
  await page.getByRole('button', { name: 'Vincular televisión' }).click();
  await expect(page.getByText('Televisión vinculada.')).toBeVisible();
  await tv.clock.runFor(5000);
  await expect(tv.locator('#notice')).toContainText('Todavía no hay promociones');

  await page
    .getByLabel('Elegir promociones')
    .setInputFiles([
      await poster('Refrescos', '2 x 1 REFRESCOS', '#b91c1c'),
      await poster('Botanas', 'BOTANAS $20', '#1d4ed8'),
    ]);
  await expect(page.getByText('Se agregaron 2 promociones.')).toBeVisible();
  const items = page.locator('.promotion-list li');
  await expect(items).toHaveCount(2);
  const small = items.first().locator('img');
  await expect.poll(() => small.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(480);
  await page.getByRole('button', { name: 'Bajar Refrescos' }).click();
  await expect(items.first()).toHaveAttribute('aria-label', 'Botanas');
  await items.first().getByLabel('Duración').selectOption('5');
  await expect(items.first().getByLabel('Duración')).toBeEnabled();
  await shot(page, 'admin');

  const list = await (
    await page.request.get(`${api}/api/v1/promotions?branch_id=${branch.id}`, { headers })
  ).json();
  const [snacks, soda] = list.promotions;
  expect([snacks.name, snacks.seconds, soda.name]).toEqual(['Botanas', 5, 'Refrescos']);
  const onScreen = tv.locator('#slides img.shown');
  // Second by second: images load in real time, so a long jump could go past one.
  const reach = async (image: string, seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      if ((await onScreen.count()) && (await onScreen.getAttribute('src')) === image) return;
      await tv.clock.runFor(1000);
      await tv.waitForTimeout(60);
    }
    await expect(onScreen).toHaveAttribute('src', image);
  };
  // It finds out by itself, without touching it.
  await reach(snacks.image, 15);
  await expect(tv.locator('#notice')).toBeEmpty();
  await reach(soda.image, 15);
  // What is painted, not only what is loaded: the red of the soda poster.
  await expect(onScreen).toHaveCSS('opacity', '1');
  const [red, green, blue] = await sharp(
    await tv.screenshot({ clip: { x: 9, y: 9, width: 1, height: 1 } }),
  )
    .removeAlpha()
    .raw()
    .toBuffer();
  expect(red > 150 && green < 60 && blue < 60).toBe(true);
  await shot(tv, 'tv-promocion');
  await reach(snacks.image, 15);
  // Without Internet it goes on with what it has.
  await context.setOffline(true);
  await reach(soda.image, 15);
  await context.setOffline(false);

  await page.getByRole('button', { name: 'Eliminar Refrescos' }).click();
  await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await expect(items).toHaveCount(1);
  await reach(snacks.image, 15);
  // Turned off and on: it does not ask for the code again.
  await tv.reload();
  await expect(onScreen).toHaveAttribute('src', snacks.image);
  await expect(page.locator('.ai-list li')).toContainText('Encendida');

  // An online order: seen and heard over the promotion, only with its number.
  const notice = tv.locator('#order'),
    notes = () => tv.evaluate(() => (window as any).notes as number);
  await page.getByRole('button', { name: 'Probar aviso' }).click();
  await expect(page.getByText('El aviso de prueba aparece')).toBeVisible();
  await tv.clock.runFor(11_000);
  await expect(notice).toContainText('Aviso de prueba');
  await tv.keyboard.press('Enter');
  await expect(notice).not.toContainText('Sin sonido');
  await expect.poll(notes).toBeGreaterThan(0);
  await tv.clock.runFor(16_000);
  await expect(notice).toBeEmpty();
  const order = await place('María Pérez');
  const quiet = await notes();
  await tv.clock.runFor(11_000);
  await expect(notice).toContainText('Pedido nuevo');
  await expect(notice).toContainText(`#${order.number}`);
  await expect(notice).not.toContainText('María');
  await expect.poll(notes).toBeGreaterThan(quiet);
  await expect(onScreen).toHaveAttribute('src', snacks.image);
  await shot(tv, 'tv-pedido');
  // Accepted in the store: it goes away.
  await post(`/orders/${order.id}/status`, {
    branch_id: branch.id,
    from: 'new',
    status: 'preparing',
  });
  await tv.clock.runFor(11_000);
  await expect(notice).toBeEmpty();
  // Nobody attends this one: it leaves by itself after a minute.
  await place('Juan López');
  await tv.clock.runFor(11_000);
  await expect(notice).toContainText('Pedido nuevo');
  await tv.clock.runFor(61_000);
  await expect(notice).toBeEmpty();

  await page.getByRole('button', { name: 'Desvincular' }).click();
  await page
    .getByRole('group', { name: '¿Dejar de usar esta televisión?' })
    .getByRole('button', { name: 'Desvincular' })
    .click();
  await expect(page.getByText('Todavía no hay televisiones vinculadas.')).toBeVisible();
  await tv.clock.runFor(31_000);
  await expect(code).toHaveText(/^\d{3} \d{3}$/);
  await expect(onScreen).toHaveCount(0);
  expect(failures).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.waitForTimeout(process.env.SHOTS ? 600 : 0);
  await shot(page, 'admin-telefono');
  await context.close();
});

test('un video se descarga una sola vez y se reproduce guardado, también al volver a encender', async ({
  page,
  browser,
}) => {
  // It plays in real time, several times.
  test.setTimeout(120_000);
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  const post = async (path: string, data: object) => {
    const r = await page.request.post(`${api}/api/v1${path}`, { headers, data });
    expect(r.ok(), await r.text()).toBeTruthy();
    return r.json();
  };
  const suffix = randomUUID().slice(0, 8),
    username = `video-${suffix}`;
  const branch = await post('/branches', {
    name: `Video ${suffix}`,
    register_count: 1,
    supplier_register: 1,
  });
  await post('/users', { username, name: 'Jefa', role: 'admin', branch_id: branch.id, password });
  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByRole('button', { name: 'Promociones', exact: true }).click();
  const picker = page.getByLabel('Elegir promociones');
  await picker.setInputFiles({
    name: 'Pesado.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.alloc(16 * 1024 * 1024),
  });
  await expect(page.getByText('el máximo es 15 MB')).toBeVisible();
  await picker.setInputFiles({
    name: 'Roto.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('no es un video'),
  });
  await expect(page.getByText('No se pudo abrir «Roto.mp4»')).toBeVisible();
  await picker.setInputFiles([
    {
      name: 'promocion.mp4',
      mimeType: 'video/mp4',
      buffer: await readFile('tests/e2e/promocion.mp4'),
    },
    await poster('Botanas', 'BOTANAS $20', '#1d4ed8'),
  ]);
  // The notice says why, if it could not be uploaded.
  await expect(page.locator('.notice', { has: page.getByLabel('Cerrar aviso') })).toContainText(
    'Se agregaron 2 promociones.',
    { timeout: 30_000 },
  );
  const items = page.locator('.promotion-list li');
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText('Video · 3 segundos');
  await expect
    .poll(() =>
      items
        .first()
        .locator('img')
        .evaluate((i: HTMLImageElement) => i.naturalWidth),
    )
    .toBe(480);
  await shot(page, 'admin-video');
  await items.nth(1).getByLabel('Duración').selectOption('5');

  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await context.newPage();
  let downloads = 0;
  tv.on('request', (r) => r.url().endsWith('/video') && downloads++);
  await tv.goto('/tv');
  const code = tv.locator('#notice strong');
  await expect(code).toHaveText(/^\d{3} \d{3}$/);
  await post('/promotions/screens', {
    branch_id: branch.id,
    code: await code.textContent(),
    name: 'Entrada',
  });
  const video = tv.locator('#slides video.shown'),
    still = tv.locator('#slides img.shown');
  const moving = async () => {
    await expect(video).toHaveCount(1, { timeout: 15_000 });
    const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
    const before = await time();
    await expect.poll(time).toBeGreaterThan(before);
  };
  // In real time: the video to its end, the image, and the video again.
  await moving();
  await expect(video).toHaveCSS('opacity', '1');
  await shot(tv, 'tv-video');
  await expect(still).toHaveCount(1, { timeout: 8000 });
  await moving();
  expect(downloads).toBe(1);
  await tv.reload();
  await moving();
  expect(downloads).toBe(1);
  // Alone in the list it starts over.
  const alone = tv.waitForResponse(
    async (r) => r.url().includes('/screen/promotions') && (await r.json()).promotions.length === 1,
  );
  await page.getByRole('button', { name: 'Eliminar Botanas' }).click();
  await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await expect(items).toHaveCount(1);
  await alone;
  await expect(still).toHaveCount(0, { timeout: 15_000 });
  const ended = await video.evaluate(
    (v: HTMLVideoElement) =>
      new Promise((done) =>
        v.addEventListener('ended', () => setTimeout(() => done(v.paused), 500)),
      ),
  );
  expect(ended).toBe(false);
  // Out of the list, it is deleted from the television.
  await page.getByRole('button', { name: 'Eliminar promocion' }).click();
  await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await expect(tv.locator('#notice')).toContainText('Todavía no hay promociones', {
    timeout: 15_000,
  });
  await expect
    .poll(() =>
      tv.evaluate(async () => (await (await caches.open('mostrador-promociones')).keys()).length),
    )
    .toBe(0);
  await context.close();
});
