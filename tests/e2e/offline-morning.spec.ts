import { test, expect, chromium, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sicarFile, sicarRow } from '../xls-fixture';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
const web = process.env.E2E_BASE_URL || 'http://127.0.0.1:5174';

test('mañana sin Internet: prender, entrar, vender en cualquier caja y seguir al volver la conexión', async ({
  request,
}) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8),
    cashier = `ana-${suffix}`,
    manager = `jefe-${suffix}`;
  const signed = await (
    await request.post(`${api}/api/v1/auth/login`, { data: { username: 'cesar', password } })
  ).json();
  const headers = { Authorization: `Bearer ${signed.access_token}` };
  const branch = await (
    await request.post(`${api}/api/v1/branches`, {
      headers,
      data: { name: `Mañana ${suffix}`, register_count: 3, supplier_register: 3 },
    })
  ).json();
  for (const [username, role] of [
    [cashier, 'employee'],
    [manager, 'admin'],
    [`falta-${suffix}`, 'employee'],
  ])
    expect(
      (
        await request.post(`${api}/api/v1/users`, {
          headers,
          data: { username, name: username, role, branch_id: branch.id, password },
        })
      ).ok(),
    ).toBeTruthy();
  const file = sicarFile([sicarRow('7501', '', 'Leche litro', '30.000000')]);
  const importing = (query: string) =>
    request.post(`${api}/api/v1/products/import?branch_id=${branch.id}&${query}`, {
      headers: { ...headers, 'Content-Type': 'application/vnd.ms-excel' },
      data: file,
    });
  const { preview_hash } = await (await importing('mode=preview')).json();
  await importing(`mode=confirm&operation_id=${randomUUID()}&preview_hash=${preview_hash}`);

  // One computer with its own browser profile, that is turned off and on.
  const profile = mkdtempSync(join(tmpdir(), 'mostrador-'));
  const turnOn = async () => {
    const context = await chromium.launchPersistentContext(profile, {
      args: ['--no-sandbox'],
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    return { context, page: context.pages()[0] };
  };
  const signIn = async (page: Page, username: string) => {
    await page.getByLabel('Usuario', { exact: true }).fill(username);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    // Quick, also when the modem is on and nothing answers.
    await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible({
      timeout: 7_000,
    });
  };
  const enter = async (page: Page, number: string) => {
    await page.getByLabel('Selecciona tu caja', { exact: true }).selectOption(number);
    await page.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Horario', exact: true, level: 1 }),
    ).toBeVisible();
  };
  const sell = async (page: Page) => {
    await page.getByLabel('Código del producto').click();
    await page.keyboard.type('7501');
    await page.keyboard.press('Enter');
    await expect(page.locator('.pos-total strong')).toHaveText('$30.00');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Cobrar' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Venta registrada' })).toBeVisible();
    await page.keyboard.press('Escape');
  };
  const connection = (page: Page, text: string) =>
    expect(page.getByText(text, { exact: true })).toBeVisible({ timeout: 20_000 });
  const focus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

  // The day before, with Internet: each person enters once at register 1.
  let { context, page } = await turnOn();
  await page.goto(web);
  await signIn(page, manager);
  await page.getByLabel('Caja de trabajo').selectOption('1');
  await expect(page.getByText('Acceso offline preparado', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await signIn(page, cashier);
  await enter(page, '1');
  await expect(page.getByText('Acceso offline preparado', { exact: false })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  // The administrator sees who is ready on this computer.
  await expect(page.getByText('2 personas pueden entrar aquí sin Internet')).toBeVisible();
  await signIn(page, manager);
  await page.getByRole('button', { name: 'Configuración', exact: true }).click();
  const ready = page.getByRole('list', { name: 'Equipo listo para vender sin Internet' });
  await expect(ready.getByRole('listitem').filter({ hasText: cashier })).toContainText(
    'Puede entrar',
  );
  await expect(ready.getByRole('listitem').filter({ hasText: `falta-${suffix}` })).toContainText(
    'debe entrar una vez con Internet',
  );
  await expect(ready).toContainText('Listo · 1 productos');
  await context.close();
  // That was yesterday: the cashier's shift ended with its cut.
  const mornings = async () =>
    (await (await request.get(`${api}/api/v1/snapshot?branch_id=${branch.id}`, { headers })).json())
      .clock;
  const before = (await mornings()).length;

  // The morning: the modem is on, but there is no Internet. Requests are never answered.
  ({ context, page } = await turnOn());
  await context.route('**/*', (route) =>
    route.request().url().includes('/api/') ? undefined : route.abort(),
  );
  await page.goto(web);
  await signIn(page, manager);
  const work = page.getByLabel('Caja de trabajo');
  await expect(work.locator('option')).toHaveText([
    'Sin caja',
    'Caja 1',
    'Caja 2',
    'Caja 3 · Proveedores',
    'Caja virtual 4',
  ]);
  await work.selectOption('2');
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  await sell(page);
  // The sale takes the whole window; the arrow returns to the menu.
  await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeHidden();
  // The total stays in view although there are notices above.
  await expect(page.locator('.pos-total strong')).toBeInViewport({ ratio: 1 });
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.getByRole('button', { name: 'Regresar al menú' }).click();
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await signIn(page, cashier);
  await enter(page, '2');
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  await sell(page);
  await connection(page, 'Sin conexión');
  await context.close();

  // Turned off and on again, still without Internet; then it returns in the middle of a sale.
  ({ context, page } = await turnOn());
  await context.route('**/*', (route) =>
    route.request().url().includes('/api/') ? undefined : route.abort(),
  );
  await page.goto(web);
  await signIn(page, cashier);
  await enter(page, '2');
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  await sell(page);
  await page.keyboard.type('7501');
  await page.keyboard.press('Enter');
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  await focus(page);
  await connection(page, 'Conectado');
  // Nothing was interrupted: the product is still there and is charged without signing in again.
  await expect(page.locator('.pos-lines tbody tr')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Venta registrada' })).toBeVisible();
  await page.keyboard.press('Escape');
  const sales = async () => {
    const days = [0, 1].map((d) =>
      new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10),
    );
    const found = await Promise.all(
      days.map(async (day) =>
        (
          await (
            await request.get(`${api}/api/v1/sales?branch_id=${branch.id}&date=${day}`, { headers })
          ).json()
        ).sales.map((s: any) => s.register_number),
      ),
    );
    return found.flat();
  };
  await expect.poll(sales).toEqual([2, 2, 2, 2]);
  // The register is now reserved for this computer.
  await expect
    .poll(
      async () =>
        await (
          await request.get(`${api}/api/v1/registers?branch_id=${branch.id}`, { headers })
        ).json(),
    )
    .toMatchObject([{ register_number: 2, username: cashier }]);
  // One entry for the shift, although the computer restarted, and its cut is accepted.
  expect((await mornings()).length).toBeLessThanOrEqual(before + 1);
  await page.getByRole('button', { name: 'Regresar al menú' }).click();
  await page.getByRole('button', { name: 'Mi corte', exact: true }).click();
  await page.getByLabel('Ventas totales · MXN').fill('90');
  await page.getByLabel('Pagos con tarjeta · MXN').fill('0');
  await page.getByLabel('Efectivo contado de ventas · MXN').fill('90');
  await page.getByRole('button', { name: 'Guardar corte', exact: true }).click();
  await expect(page.getByRole('cell', { name: '$90.00', exact: true }).first()).toBeVisible();
  await expect(page.getByText('requieren revisión')).toHaveCount(0);
  // Two people at the same register without Internet: the second keeps selling and is told.
  await context.close();
  const rival = await (
    await request.post(`${api}/api/v1/auth/login`, { data: { username: manager, password } })
  ).json();
  ({ context, page } = await turnOn());
  await context.setOffline(true);
  await page.goto(web);
  await signIn(page, cashier);
  await enter(page, '1');
  await expect
    .poll(async () =>
      (
        await request.post(`${api}/api/v1/registers/select`, {
          headers: { Authorization: `Bearer ${rival.access_token}` },
          data: { branch_id: branch.id, register_number: 1 },
        })
      ).status(),
    )
    .toBe(200);
  await context.setOffline(false);
  await connection(page, 'Conectado');
  await expect(page.getByText('La caja 1 ya está ocupada', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  await sell(page);
  await expect.poll(sales).toHaveLength(5);
  await context.close();
  rmSync(profile, { recursive: true, force: true });
});
