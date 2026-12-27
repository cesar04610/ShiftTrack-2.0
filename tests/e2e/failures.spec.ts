import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
const password = 'ShiftTrack-demo-2026!',
  api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
async function setup(page: Page, register: string) {
  const s = randomUUID().slice(0, 8),
    username = `caja-${s}`;
  const token = (
    await (
      await page.request.post(`${api}/api/v1/auth/login`, { data: { username: 'cesar', password } })
    ).json()
  ).access_token;
  const call = async (path: string, data?: any) => {
    const o = { headers: { Authorization: `Bearer ${token}` } };
    const r = data
      ? await page.request.post(`${api}/api/v1${path}`, { ...o, data })
      : await page.request.get(`${api}/api/v1${path}`, o);
    const j = await r.json();
    if (!r.ok()) throw Error(path + JSON.stringify(j));
    return j;
  };
  const branch_id = (
    await call('/branches', { name: `R ${s}`, register_count: 2, supplier_register: 2 })
  ).id;
  const user = (
    await call('/users', { username, name: 'Caja prueba', role: 'employee', branch_id, password })
  ).id;
  await call('/treasury/opening', {
    branch_id,
    cash_cents: '1000000',
    bank_cents: '0',
    supplier_cents: '500000',
  });
  const base = {
    clave: '750',
    clave_alterna: '',
    description: 'Jugo',
    price_cents: 1500,
    cost_mills: 1000,
    bulk: false,
    vat: false,
    ieps: false,
    pack_pieces: 1,
    cost_per_pack: false,
  };
  const product = await call('/products', { branch_id, operation_id: randomUUID(), product: base });
  const enter = async () => {
    await page.goto('/');
    await page.getByLabel('Usuario', { exact: true }).fill(username);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await page.getByLabel('Selecciona tu caja', { exact: true }).selectOption(register);
    await page.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chihuahua' }).format(
    new Date(Date.now() - 5 * 3600e3),
  );
  const sales = async () => (await call(`/sales?branch_id=${branch_id}&date=${today}`)).sales;
  return { call, branch_id, user, product, base, enter, sales, today };
}
async function sell(page: Page, received = '') {
  const menu = page.getByRole('button', { name: 'Ventas', exact: true });
  if (await menu.isVisible()) await menu.click();
  await expect(page.getByLabel('Código del producto')).toBeFocused();
  await page.keyboard.type('750');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pos-lines tbody tr')).toHaveCount(1);
  // An Enter right after a scan belongs to the scanner.
  await page.waitForTimeout(150);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  if (received) await page.keyboard.type(received);
  await page.keyboard.press('Enter');
}
const outbox = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<any>((ok) => {
        const r = indexedDB.open('shifttrack-v1');
        r.onsuccess = () => {
          const q = r.result.transaction('outbox').objectStore('outbox').getAll();
          q.onsuccess = () => {
            r.result.close();
            ok(
              q.result
                .filter((x: any) => x.state !== 'confirmed')
                .map((x: any) => [x.command.type, x.state, x.message]),
            );
          };
        };
      }),
  );
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
test('una foto rechazada no detiene las ventas', async ({ page, context }) => {
  const x = await setup(page, '1');
  const task = (
    await x.call('/tasks', {
      branch_id: x.branch_id,
      user_id: x.user,
      title: 'Limpiar',
      due_date: x.today,
    })
  ).id;
  await x.enter();
  await page.getByRole('button', { name: 'Tareas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Limpiar' })).toBeVisible();
  await context.setOffline(true);
  await page
    .locator('input[name=photo]')
    .setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: 'Completar tarea' }).click();
  await expect(page.getByText('Completada', { exact: true })).toBeVisible();
  await sell(page);
  await expect(page.getByRole('dialog', { name: 'Venta registrada' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Regresar al menú' }).click();
  // An administrator removes the task before the photo arrives.
  await x.call(`/tasks/${task}/delete`, { branch_id: x.branch_id });
  await context.setOffline(false);
  await expect.poll(async () => (await x.sales()).length, { timeout: 15000 }).toBe(1);
  await expect
    .poll(() => outbox(page))
    .toEqual([['task.complete', 'needs_review', 'Tarea no encontrada.']]);
});
test('un catálogo en descarga no altera la caja de proveedores', async ({ page }) => {
  const x = await setup(page, '2');
  await x.enter();
  await page.getByRole('button', { name: 'Caja proveedores', exact: true }).click();
  await page.getByRole('button', { name: 'Agregar proveedores' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Empresa').fill('Bimbo');
  await dialog.getByRole('button', { name: 'Agregar proveedor' }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator('section.card', { hasText: 'Recibir caja' }).getByRole('button').click();
  await expect(page.getByText('Cierra con conteo')).toBeVisible();
  await expect.poll(() => outbox(page)).toEqual([]);
  const form = page.locator('section.card', { hasText: 'Registrar pago' });
  const pay = async (amount: string) => {
    await form.getByLabel('Proveedor').fill('Bim');
    await page.getByRole('option').first().click();
    await form.getByLabel('Importe · MXN').fill(amount);
    await form.getByRole('button', { name: 'Guardar ticket' }).click();
  };
  await page.route(/\/api\/v1\/products\?/, async (route) => {
    await new Promise((done) => setTimeout(done, 5000));
    await route.continue().catch(() => {});
  });
  await x.call(`/products/${x.product.id}`, {
    branch_id: x.branch_id,
    version: x.product.version,
    product: { ...x.base, price_cents: 1600 },
  });
  const downloading = page.waitForRequest(/\/api\/v1\/products\?/);
  await page.getByRole('button', { name: 'Sincronizar y actualizar' }).click();
  await downloading;
  await page.waitForTimeout(2500);
  await pay('100');
  await expect(page.locator('.stats')).toContainText('$4,900.00');
  // The first download ends here; the one started by the payment is still running.
  await page.waitForTimeout(3300);
  await pay('50');
  await expect(page.locator('.stats')).toContainText('$4,850.00');
  await expect.poll(() => outbox(page)).toEqual([]);
});
test('un error pasajero no saca de la caja y «Paga con» rechaza un código escaneado', async ({
  page,
}) => {
  const x = await setup(page, '1');
  let failed = 0;
  await page.route('**/registers/heartbeat', (route) => {
    failed++;
    return route.fulfill({
      status: 500,
      json: { code: 'INTERNAL_ERROR', message: 'No se pudo completar la operación.' },
    });
  });
  await x.enter();
  await expect.poll(() => failed).toBeGreaterThan(0);
  await sell(page, '012345678905');
  await expect(page.getByRole('dialog')).toContainText('El cambio sería de $12,345,678,890.00');
  expect(await x.sales()).toHaveLength(0);
  // The next thing typed replaces it.
  await page.keyboard.type('200');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Venta registrada' })).toContainText('$185.00');
});
test('la hora de la venta es la real aunque el equipo duerma o su reloj cambie', async ({
  page,
}) => {
  const x = await setup(page, '1');
  await page.addInitScript(() => {
    const w = window as any,
      mono = performance.now.bind(performance),
      wall = Date.now;
    w.sleep = 0;
    w.back = 0;
    performance.now = () => mono() - w.sleep;
    Date.now = () => wall() - w.back;
  });
  await x.enter();
  await page.waitForTimeout(6000);
  await page.evaluate(() => ((window as any).sleep = 5000));
  await page.waitForTimeout(5500);
  const slept = Date.now();
  await sell(page);
  await expect.poll(async () => (await x.sales()).length).toBe(1);
  expect(Date.parse((await x.sales())[0].occurred_at)).toBeGreaterThan(slept - 2500);
  await page.keyboard.press('Escape');
  // The computer's clock is set back one hour.
  await page.evaluate(() => ((window as any).back = 3_600_000));
  const changed = Date.now();
  await sell(page);
  await expect.poll(async () => (await x.sales()).length).toBe(2);
  expect(Date.parse((await x.sales())[1].occurred_at)).toBeGreaterThan(changed - 2500);
});
test('una pantalla que falla muestra un aviso y conserva el menú', async ({ page }) => {
  await page.route(/\/api\/v1\/inventory\/log/, (route) =>
    route.fulfill({ json: { entries: [null] } }),
  );
  await setup(page, '1');
  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill('cesar');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByRole('button', { name: 'Inventario', exact: true }).click();
  await page.getByRole('tab', { name: 'Bitácora' }).click();
  await expect(page.getByText('Esta pantalla tuvo un problema')).toBeVisible();
  await page.getByRole('button', { name: 'Productos', exact: true }).click();
  await expect(page.getByLabel('Buscar producto')).toBeVisible();
});
test('lo que se cobra mientras se envía otra venta sale enseguida', async ({ page }) => {
  const x = await setup(page, '1');
  await x.enter();
  let held = 0;
  await page.route('**/sync/push', async (route) => {
    if (!held++) await new Promise((done) => setTimeout(done, 3000));
    await route.continue();
  });
  await sell(page);
  await expect.poll(() => held).toBe(1);
  await page.keyboard.press('Escape');
  await sell(page);
  await expect(page.getByRole('dialog', { name: 'Venta registrada' })).toBeVisible();
  expect(await x.sales()).toHaveLength(0);
  // Well before the round of every 30 seconds.
  await expect.poll(async () => (await x.sales()).length, { timeout: 10000 }).toBe(2);
});
