import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { sicarFile, sicarRow } from '../xls-fixture';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';

test('caja de proveedores: foto y captura del ticket, producto nuevo y ganancia, que suma al inventario', async ({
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
    sicarRow('7501', '', 'Papas sal 45g', '60.000000', { cost: '50.000' }),
    sicarRow('7502', '', 'Papas limón 45g', '30.000000', { cost: '25.000' }),
    sicarRow('7505', '', 'Refresco 600ml', '20.000000', { vat: true, cost: '10.000' }),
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
    .fill('1820.12');
  await page.getByRole('button', { name: 'Guardar ticket' }).click();

  // Right after paying, the photo and the capture are offered; both are optional.
  const saved = page
    .locator('.card')
    .filter({ has: page.getByRole('heading', { name: 'Ticket guardado', exact: true }) });
  await expect(saved).toContainText('Sabritas · $1,820.12');
  await expect(page.locator('.pending-panel')).toHaveCount(0);
  await saved.getByRole('button', { name: 'Capturar ticket' }).click();
  const capture = page.getByRole('dialog', { name: 'Capturar ticket' });
  const code = capture.getByLabel('Escanea o escribe el código, o busca por nombre');
  // A barcode scanner types the code and Enter; then the pieces and Enter.
  await code.fill('7501');
  await code.press('Enter');
  // Its data: barcode, purchase and sale prices and the profit between them.
  const pending = capture.locator('.capture-pending');
  await expect(pending.getByRole('heading', { name: 'Papas sal 45g' })).toBeVisible();
  await expect(pending).toContainText('Código de barras7501');
  await expect(pending.getByLabel('Precio de compra')).toHaveValue('50');
  await expect(pending.getByLabel('Precio de venta')).toHaveValue('60.00');
  await expect(pending.getByLabel('Ganancia %')).toHaveValue('20');
  await expect(pending).toContainText(
    'Ganancia de $10.00 por pieza (20% sobre el precio de compra)',
  );
  await expect(capture.getByLabel('¿Cuántas piezas llegaron?')).toBeFocused();
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('10');
  await capture.getByLabel('¿Cuántas piezas llegaron?').press('Enter');
  await code.fill('limón');
  await capture.getByRole('button', { name: /Papas limón 45g/ }).click();
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('19');
  await capture.getByRole('button', { name: 'Aceptar' }).click();
  const foot = capture.locator('.capture-foot');
  await expect(foot).toContainText('Capturado$975.00');
  await expect(
    capture.getByRole('list', { name: 'Productos del ticket' }).locator('li').first(),
  ).toContainText('10 piezas × $50.00 · venta $60.00 · ganancia 20%');
  await expect(foot).toContainText('Diferencia−$845.12');
  // It does not match: the cashier is warned before saving, and finds the missing piece.
  await capture.getByRole('button', { name: 'Guardar captura' }).click();
  await expect(capture.getByRole('alert')).toContainText('No cuadra por $845.12');
  // Scanning it again adds to the same line; this time the cashier raises its sale price.
  await code.fill('7502');
  await code.press('Enter');
  await expect(pending.getByLabel('Precio de venta')).toHaveValue('30.00');
  await pending.getByLabel('Precio de venta').fill('32');
  await expect(pending.getByLabel('Ganancia %')).toHaveValue('28');
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('1');
  await capture.getByLabel('¿Cuántas piezas llegaron?').press('Enter');
  const lines = capture.getByRole('list', { name: 'Productos del ticket' }).locator('li');
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(1)).toContainText('20 piezas × $25.00 · venta $32.00 · ganancia 28%');
  await expect(foot).toContainText('Diferencia−$820.12');

  // A code that is not in the catalog opens the same window, empty, with only the barcode.
  await code.fill('7509999');
  await code.press('Enter');
  await expect(pending.getByRole('heading', { name: 'Producto nuevo' })).toBeVisible();
  await expect(pending).toContainText('Código de barras7509999');
  await expect(pending.getByLabel('Descripción')).toBeFocused();
  await expect(pending.getByLabel('Precio de compra')).toHaveValue('');
  await expect(pending.getByLabel('Precio de venta')).toHaveValue('');
  await pending.getByRole('button', { name: 'Guardar producto' }).click();
  await expect(capture.getByRole('alert')).toContainText('Escribe la descripción del producto.');
  await pending.getByLabel('Descripción').fill('Takis fuego 70g');
  // Bought at $50 and sold with 20% profit: the system gives the $60 sale price.
  await pending.getByLabel('Precio de compra').fill('50');
  await pending.getByLabel('Ganancia %').fill('20');
  await expect(pending.getByLabel('Precio de venta')).toHaveValue('60.00');
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('12');
  await pending.getByRole('button', { name: 'Guardar producto' }).click();
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(2)).toContainText('Takis fuego 70g · nuevo');
  await expect(lines.nth(2)).toContainText('12 piezas × $50.00 · venta $60.00 · ganancia 20%');
  await expect(foot).toContainText('Diferencia−$220.12');

  // Bought by the box: Tamix comes in boxes of 24 at $52.06 the box and sells at $4 a piece.
  await code.fill('7509000');
  await code.press('Enter');
  await pending.getByLabel('Descripción').fill('Tamix Picositas');
  await pending.getByLabel('Viene en caja').check();
  await pending.getByLabel('Piezas por caja').fill('24');
  await expect(pending.getByLabel('El precio de compra es')).toHaveValue('box');
  await pending.getByLabel('Precio de compra por caja').fill('52.06');
  await pending.getByLabel('Precio de venta por pieza').fill('4');
  await expect(pending.getByLabel('Ganancia %')).toHaveValue('84.4');
  await expect(pending).toContainText('Cuesta $2.169 por pieza');
  await capture.getByLabel('¿Cuántas cajas llegaron?').fill('2');
  await expect(pending).toContainText('Entran 48 piezas al inventario.');
  await pending.getByRole('button', { name: 'Guardar producto' }).click();
  await expect(lines.nth(3)).toContainText(
    '2 cajas (48 piezas) × $52.06 la caja · venta $4.00 · ganancia 84.4%',
  );
  await expect(lines.nth(3)).toContainText('$104.12');
  await expect(foot).toContainText('Diferencia−$116.00');

  // The ticket comes with IVA: the products that carry it add 16% before comparing.
  await code.fill('7505');
  await code.press('Enter');
  await expect(pending.getByLabel('Lleva IVA')).toBeChecked();
  await expect(pending.getByLabel('Lleva IEPS')).not.toBeChecked();
  // Sold at $23.20 with IVA, bought at $10 + IVA: 100%.
  await expect(pending.getByLabel('Ganancia %')).toHaveValue('100');
  await capture.getByLabel('¿Cuántas piezas llegaron?').fill('10');
  await capture.getByLabel('¿Cuántas piezas llegaron?').press('Enter');
  await expect(lines.nth(4)).toContainText('$100.00');
  await expect(foot).toContainText('Diferencia−$16.00');
  await foot.getByLabel('Con IVA (16%)').check();
  await expect(lines.nth(4)).toContainText('10 piezas × $10.00 + IVA');
  await expect(lines.nth(4)).toContainText('$116.00');
  await expect(foot).toContainText('Diferencia$0.00');
  await expect(capture.locator('.capture-foot')).toContainText(
    'Al guardar: 2 productos nuevos y 1 producto cambiado en el catálogo.',
  );
  await capture.getByRole('button', { name: 'Guardar captura' }).click();
  const done = page.getByRole('dialog', { name: 'Ticket capturado' });
  await expect(done.getByRole('status')).toContainText('Capturado correctamente');
  await expect(done.getByRole('status')).toContainText(
    '2 productos nuevos dados de alta · 1 producto actualizado en el catálogo.',
  );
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
    /Takis fuego 70g.*\$600\.00/,
    /Tamix Picositas.*2 cajas \(48 piezas\).*\$104\.12/,
    /Refresco 600ml.*\+ IVA.*\$116\.00/,
  ]);
  await view.getByRole('button', { name: 'Cerrar' }).click();

  // The pieces are in the inventory.
  await page.getByRole('button', { name: 'Inventario', exact: true }).click();
  await page.getByLabel('O busca el producto por nombre o clave').fill('7502');
  await page.keyboard.press('Enter');
  await expect(page.locator('.inv-stock strong')).toHaveText('20 piezas');
  await page.getByRole('button', { name: 'Buscar otro' }).click();
  await page.getByLabel('O busca el producto por nombre o clave').fill('7509999');
  await page.keyboard.press('Enter');
  await expect(page.locator('.inv-stock strong')).toHaveText('12 piezas');
  await page.getByRole('button', { name: 'Buscar otro' }).click();
  await page.getByLabel('O busca el producto por nombre o clave').fill('7509000');
  await page.keyboard.press('Enter');
  await expect(page.locator('.inv-stock strong')).toHaveText('48 piezas');

  // The catalog keeps the new product and the new price.
  const catalog = await (
    await page.request.get(`${api}/api/v1/products?branch_id=${branch.id}`, { headers })
  ).json();
  const product = (clave: string) => catalog.products.find((p: any[]) => p[1] === clave);
  expect(product('7509999').slice(3)).toEqual([
    'Takis fuego 70g',
    6000,
    0,
    50000,
    0,
    0,
    1,
    0,
    [],
    '',
    '',
  ]);
  expect(product('7509000').slice(3)).toEqual([
    'Tamix Picositas',
    400,
    0,
    52060,
    0,
    0,
    24,
    1,
    [],
    '',
    '',
  ]);
  expect(product('7502')[4]).toBe(3200);
  expect(product('7501')[4]).toBe(6000);
});
