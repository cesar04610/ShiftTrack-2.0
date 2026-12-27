import { test, expect, devices } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sicarFile, sicarRow } from '../xls-fixture';
import { barcodeVideo } from '../barcode-video';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
// The fake camera shows the barcode of the Kermato in the test catalog.
const video = join(tmpdir(), `mostrador-inventory-${process.pid}.y4m`);
barcodeVideo('7501055302925', video);
const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
test.use({
  ...phone,
  permissions: ['camera'],
  launchOptions: {
    executablePath:
      process.env.CHROMIUM_PATH ||
      (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-video-capture=${video}`,
    ],
  },
});
test('inventario: conteo en teléfono con cámara y búsqueda; bitácora solo para administración', async ({
  page,
  browser,
}) => {
  const suffix = randomUUID().slice(0, 8),
    username = `inv-${suffix}`;
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  // It is always past 2 in the morning at this store: the log goes by calendar days, so it must
  // show these counts although the work day (05:00 to 05:00) is still yesterday's.
  const offset = ((2 - new Date().getUTCHours() + 35) % 24) - 11,
    timezone = `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
  const branch = await (
    await page.request.post(`${api}/api/v1/branches`, {
      headers,
      data: { name: `Inventario ${suffix}`, timezone, register_count: 2, supplier_register: 2 },
    })
  ).json();
  expect(
    (
      await page.request.post(`${api}/api/v1/users`, {
        headers,
        data: { username, name: 'Fulanito', role: 'employee', branch_id: branch.id, password },
      })
    ).ok(),
  ).toBeTruthy();
  const file = sicarFile([
    sicarRow('7501055302925', '', 'Kermato litro', '30.000000'),
    sicarRow('1000', '', 'Aguacate kg', '58.000000', { bulk: true }),
  ]);
  const importing = (mode: string, extra = '') =>
    page.request.post(`${api}/api/v1/products/import?branch_id=${branch.id}&mode=${mode}${extra}`, {
      headers: { ...headers, 'Content-Type': 'application/vnd.ms-excel' },
      data: file,
    });
  const preview = await (await importing('preview')).json();
  expect(
    (
      await importing(
        'confirm',
        `&operation_id=${randomUUID()}&preview_hash=${preview.preview_hash}`,
      )
    ).ok(),
  ).toBeTruthy();

  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByLabel('Selecciona tu caja', { exact: true }).selectOption('1');
  await page.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  await page.getByRole('button', { name: 'Abrir menú' }).click();
  await page.getByRole('button', { name: 'Inventario', exact: true }).click();
  // Employees count; the log is only for administrators.
  await expect(page.getByRole('tab', { name: 'Bitácora' })).toHaveCount(0);

  // The camera finds the product and shows its stock: never counted, so 0.
  await page.getByRole('button', { name: 'Escanear con la cámara' }).click();
  await expect(page.getByRole('heading', { name: 'Kermato litro' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('dialog', { name: 'Escanear con la cámara' })).toHaveCount(0);
  const stock = page.locator('.inv-stock strong');
  await expect(stock).toHaveText('0 piezas');
  await expect(page.locator('.inv-stock')).toContainText('Nunca se ha contado este producto.');
  await page.getByLabel('¿Cuántas piezas contaste?').fill('23');
  await page.getByRole('button', { name: 'Una pieza más' }).click();
  await page.getByRole('button', { name: 'Guardar conteo' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Conteo guardado' })).toHaveText(
    'Conteo guardado: se pusieron 24 piezas.',
  );
  await expect(stock).toHaveText('24 piezas');
  await expect(page.locator('.inv-stock')).toContainText('por Fulanito');

  // Search by name; bulk products are counted in kilos.
  await page.getByRole('button', { name: 'Buscar otro' }).click();
  await page.getByLabel('O busca el producto por nombre o clave').fill('aguacate');
  await page.getByRole('button', { name: /Aguacate kg/ }).click();
  await page.getByLabel('¿Cuántos kilos contaste?').fill('1.5');
  await page.getByRole('button', { name: 'Guardar conteo' }).click();
  await expect(stock).toHaveText('1.5 kg');

  // Counting the Kermato again with fewer pieces takes them off.
  await page.getByRole('button', { name: 'Buscar otro' }).click();
  await page.getByLabel('O busca el producto por nombre o clave').fill('7501055302925');
  await page.keyboard.press('Enter');
  await expect(stock).toHaveText('24 piezas');
  await page.getByLabel('¿Cuántas piezas contaste?').fill('14');
  await page.getByRole('button', { name: 'Guardar conteo' }).click();
  await expect(stock).toHaveText('14 piezas');

  // The administrator sees who changed what in the log.
  const desk = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 1280, height: 860 },
  });
  const admin = await desk.newPage();
  await admin.goto('/');
  await admin.getByLabel('Usuario', { exact: true }).fill('cesar');
  await admin.getByLabel('Contraseña', { exact: true }).fill(password);
  await admin.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await admin.getByLabel('Sucursal', { exact: true }).selectOption(branch.id);
  await admin.getByRole('button', { name: 'Inventario', exact: true }).click();
  await admin.getByRole('tab', { name: 'Bitácora' }).click();
  const log = admin.getByRole('list', { name: 'Movimientos de inventario' }).locator('li p');
  await expect(log).toHaveText([
    'Fulanito quitó 10 piezas de Kermato litro',
    'Fulanito puso 1.5 kg de Aguacate kg',
    'Fulanito puso 24 piezas de Kermato litro',
  ]);
  await admin.getByLabel('Persona o producto').fill('aguacate');
  await expect(log).toHaveText(['Fulanito puso 1.5 kg de Aguacate kg']);
  await desk.close();
});
