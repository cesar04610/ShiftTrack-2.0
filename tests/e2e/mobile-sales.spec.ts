import { test, expect, devices } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sicarFile, sicarRow } from '../xls-fixture';
import { barcodeVideo } from '../barcode-video';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
// The fake camera shows the barcode of the Coca cola in the test catalog.
const video = join(tmpdir(), `mostrador-barcode-${process.pid}.y4m`);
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
test('venta en teléfono: cámara, búsqueda, kilos, cobro con billete y botón atrás', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8),
    username = `cel-${suffix}`;
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  const branch = await (
    await page.request.post(`${api}/api/v1/branches`, {
      headers,
      data: { name: `Celular ${suffix}`, register_count: 2, supplier_register: 2 },
    })
  ).json();
  expect(
    (
      await page.request.post(`${api}/api/v1/users`, {
        headers,
        data: {
          username,
          name: 'Cajera celular',
          role: 'employee',
          branch_id: branch.id,
          password,
        },
      })
    ).ok(),
  ).toBeTruthy();
  const file = sicarFile([
    sicarRow('7501055302925', '', 'Coca cola pet 2L', '43.000000'),
    sicarRow('dt', '608890030475', 'Tamix Picositas', '3.703700', { ieps: true }),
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
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  // The phone gets the touch screen, not the computer one with keyboard shortcuts.
  await expect(page.getByRole('button', { name: 'Escanear' })).toBeVisible();
  await expect(page.getByLabel('Código del producto')).toHaveCount(0);
  const total = page.locator('.m-pay-bar strong'),
    lines = page.getByRole('list', { name: 'Productos de la venta' }).getByRole('listitem');

  // The camera reads the barcode once, even while it stays in front of it.
  await page.getByRole('button', { name: 'Escanear' }).click();
  const camera = page.getByRole('dialog', { name: 'Escanear con la cámara' });
  await expect(camera.getByRole('status')).toHaveText('Coca cola pet 2L · $43.00', {
    timeout: 20_000,
  });
  await page.waitForTimeout(2500);
  await expect(camera).toContainText('1 producto · $43.00');
  await camera.getByRole('button', { name: 'Listo' }).click();
  await expect(lines).toHaveCount(1);
  await expect(total).toHaveText('$43.00');

  // Search by name; a bulk product enters as one kilo and is weighed in kilos.
  await page.getByRole('button', { name: 'Buscar producto' }).click();
  await page.getByLabel('Buscar por nombre o clave').fill('aguacate');
  await page.getByRole('button', { name: /Aguacate kg/ }).click();
  await page.getByRole('button', { name: /Cantidad de Aguacate kg/ }).click();
  await page.getByLabel('Cantidad en kilos').fill('0.5');
  await expect(page.getByRole('dialog', { name: 'Aguacate kg' })).toContainText('0.500 kg');
  await page.getByRole('button', { name: '750 g' }).click();
  await expect(page.getByLabel('Cantidad en kilos')).toHaveValue('0.75');
  await expect(page.getByRole('dialog', { name: 'Aguacate kg' })).toContainText('$43.50');
  await page.getByRole('button', { name: 'Aceptar' }).click();
  // A typed code goes straight to the sale, and + adds pieces.
  await page.getByRole('button', { name: 'Buscar producto' }).click();
  await page.getByLabel('Buscar por nombre o clave').fill('608890030475');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Agregar una pieza de Tamix Picositas' }).click();
  await expect(lines).toHaveCount(3);
  await expect(total).toHaveText('$94.50');
  await page.getByRole('button', { name: 'Eliminar Tamix Picositas' }).click();
  await expect(total).toHaveText('$86.50');

  // Charging: cash by default, a bill button, and the change.
  await page.getByRole('button', { name: 'Cobrar' }).click();
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await expect(pay.getByRole('radio', { name: 'Efectivo' })).toBeChecked();
  await pay.getByRole('button', { name: '$100', exact: true }).click();
  await expect(pay.locator('.m-amount.change strong')).toHaveText('$13.50');
  await pay.getByRole('button', { name: 'Terminar venta' }).click();
  const done = page.getByRole('dialog', { name: 'Venta registrada' });
  await expect(done).toContainText('Cambio entregado');
  await expect(done.locator('strong')).toHaveText('$13.50');
  // Android's back button closes the window and stays in Mostrador.
  await page.goBack();
  await expect(done).toBeHidden();
  await expect(page.getByRole('button', { name: 'Escanear' })).toBeVisible();
  await expect(total).toHaveText('$0.00');
  await page.getByRole('button', { name: 'Ventas del turno' }).click();
  await expect(page.locator('.turn-sales strong')).toHaveText(['$86.50', '$86.50', '$0.00']);

  await expect
    .poll(async () => {
      const day = new Date().toISOString().slice(0, 10),
        before = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      let found: any[] = [];
      for (const date of [day, before])
        found = found.concat(
          (
            await (
              await page.request.get(`${api}/api/v1/sales?branch_id=${branch.id}&date=${date}`, {
                headers,
              })
            ).json()
          ).sales,
        );
      return found.map((s) => [s.payment, s.total_cents, s.received_cents, s.items.length]);
    })
    .toEqual([['cash', '8650', '10000', 2]]);
});
