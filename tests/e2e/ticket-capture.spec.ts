import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { sicarFile, sicarRow } from '../xls-fixture';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';

test('caja de proveedores: foto y captura del ticket producto por producto, que suma al inventario', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8),
    username = `prov-${suffix}`;
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  const branch = await (
    await page.request.post(`${api}/api/v1/branches`, {
      headers,
      data: { name: `Tickets ${suffix}`, register_count: 3, supplier_register: 3 },
    })
  ).json();
  expect(
    (
      await page.request.post(`${api}/api/v1/users`, {
        headers,
        data: { username, name: 'Cajero tres', role: 'employee', branch_id: branch.id, password },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await page.request.post(`${api}/api/v1/treasury/opening`, {
        headers,
        data: {
          branch_id: branch.id,
          cash_cents: '500000',
          bank_cents: '0',
          supplier_cents: '300000',
        },
      })
    ).ok(),
  ).toBeTruthy();
  const file = sicarFile([
    sicarRow('7501', '', 'Papas sal 45g', '18.000000', { cost: '50.000' }),
    sicarRow('7502', '', 'Papas limón 45g', '18.000000', { cost: '25.000' }),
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
  await page.getByLabel('Selecciona tu caja', { exact: true }).selectOption('3');
  await page.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  await page.getByRole('button', { name: 'Caja proveedores', exact: true }).click();
  await page.getByRole('button', { name: 'Agregar proveedores', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Agregar proveedor' });
  await dialog.getByLabel('Empresa', { exact: true }).fill('Sabritas');
  await dialog.getByRole('button', { name: 'Agregar proveedor', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Abrir mi turno' }).click();
  await expect(page.getByRole('heading', { name: 'Cerrar y entregar turno' })).toBeVisible();
  await page.getByRole('button', { name: 'Caja proveedores', exact: true }).click();
  await page.getByLabel('Proveedor', { exact: true }).fill('sabri');
  await page.getByRole('option', { name: /^Sabritas/ }).click();
  await page
    .locator('.card')
    .filter({ has: page.getByRole('heading', { name: 'Registrar pago', exact: true }) })
    .getByLabel('Importe · MXN', { exact: true })
    .fill('1000');
  await page.getByRole('button', { name: 'Guardar ticket' }).click();

  // Right after paying, the photo and the capture are offered; both are optional.
  const saved = page
    .locator('.card')
    .filter({ has: page.getByRole('heading', { name: 'Ticket guardado', exact: true }) });
  await expect(saved).toContainText('Sabritas · $1,000.00');
  await expect(page.locator('.pending-panel')).toHaveCount(0);
  await saved.getByRole('button', { name: 'Capturar ticket' }).click();
  const capture = page.getByRole('dialog', { name: 'Capturar ticket' });
  const code = capture.getByLabel('Escanea o escribe el código, o busca por nombre');
  // A barcode scanner types the code and Enter; then the pieces and Enter.
  await code.fill('7501');
  await code.press('Enter');
  await expect(capture.locator('.capture-pending')).toContainText('Precio de compra$50.00');
  await expect(capture.locator('.capture-pending')).toContainText('Precio de venta$18.00');
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('10');
  await capture.getByLabel('¿Cuántas piezas llegaron?').press('Enter');
  await code.fill('limón');
  await capture.getByRole('button', { name: /Papas limón 45g/ }).click();
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('19');
  await capture.getByRole('button', { name: 'Aceptar' }).click();
  const foot = capture.locator('.capture-foot');
  await expect(foot).toContainText('Capturado$975.00');
  await expect(foot).toContainText('Diferencia−$25.00');
  // It does not match: the cashier is warned before saving, and finds the missing piece.
  await capture.getByRole('button', { name: 'Guardar captura' }).click();
  await expect(capture.getByRole('alert')).toContainText('No cuadra por $25.00');
  await code.fill('7502');
  await code.press('Enter');
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('1');
  await capture.getByLabel('¿Cuántas piezas llegaron?').press('Enter');
  await expect(
    capture.getByRole('list', { name: 'Productos del ticket' }).locator('li'),
  ).toHaveCount(2);
  await expect(foot).toContainText('Diferencia$0.00');
  await capture.getByRole('button', { name: 'Guardar captura' }).click();
  const done = page.getByRole('dialog', { name: 'Ticket capturado' });
  await expect(done.getByRole('status')).toContainText('Capturado correctamente');
  await done.getByRole('button', { name: 'Listo' }).click();
  await expect(saved.getByText('Capturado correctamente')).toBeVisible();
  await expect(saved.getByRole('button', { name: 'Capturar ticket' })).toHaveCount(0);

  // The photo of the paper ticket.
  const image = await sharp({
    create: { width: 300, height: 500, channels: 3, background: '#eeeeee' },
  })
    .jpeg()
    .toBuffer();
  await saved
    .getByLabel('Foto del ticket de Sabritas')
    .setInputFiles({ name: 'ticket.jpg', mimeType: 'image/jpeg', buffer: image });
  await expect(page.getByText('Foto del ticket de Sabritas guardada.')).toBeVisible();
  await expect(saved.getByRole('button', { name: 'Ver foto' })).toBeVisible();
  const table = page
    .locator('.card')
    .filter({ has: page.getByRole('heading', { name: 'Tickets de compra y pago · hoy' }) });
  await expect(table.getByText('Capturado correctamente')).toBeVisible();
  await table.getByRole('button', { name: 'Ver captura' }).click();
  const view = page.getByRole('dialog', { name: 'Captura del ticket' });
  await expect(view.locator('li')).toHaveText([
    /Papas sal 45g.*\$500\.00/,
    /Papas limón 45g.*\$500\.00/,
  ]);
  await view.getByRole('button', { name: 'Cerrar' }).click();

  // The pieces are in the inventory.
  await page.getByRole('button', { name: 'Inventario', exact: true }).click();
  await page.getByLabel('O busca el producto por nombre o clave').fill('7502');
  await page.keyboard.press('Enter');
  await expect(page.locator('.inv-stock strong')).toHaveText('20 piezas');
});
