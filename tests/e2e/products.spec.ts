import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
test('productos: alta, modificación, venta con el precio nuevo y eliminación', async ({ page }) => {
  const suffix = randomUUID().slice(0, 8),
    username = `caja-${suffix}`;
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  const created = await page.request.post(`${api}/api/v1/branches`, {
    headers,
    data: { name: `Ventas ${suffix}`, register_count: 2, supplier_register: 2 },
  });
  expect(created.ok()).toBeTruthy();
  const branch = await created.json();
  expect(
    (
      await page.request.post(`${api}/api/v1/users`, {
        headers,
        data: { username, name: 'Caja prueba', role: 'employee', branch_id: branch.id, password },
      })
    ).ok(),
  ).toBeTruthy();

  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill('cesar');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByLabel('Sucursal', { exact: true }).selectOption(branch.id);
  await page.getByRole('button', { name: 'Productos', exact: true }).click();
  const search = page.getByLabel('Buscar producto'),
    editor = page.locator('dialog.product-dialog'),
    list = page.locator('.product-list tbody tr');

  // An unknown code scanned in the search box starts a new product with that code.
  await search.fill('7509999');
  await search.press('Enter');
  await expect(editor.getByRole('heading', { name: 'Nuevo producto' })).toBeVisible();
  await expect(editor.getByLabel('Clave o código de barras')).toHaveValue('7509999');
  await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('Escribe la descripción.');
  await editor.getByLabel('Descripción').fill('Jugo de prueba');
  await editor.getByLabel('Precio de compra', { exact: true }).fill('7.81');
  // The same product as SICAR's window: 7.81 net sold at 9.00.
  await editor.getByLabel('Precio venta neto 1').fill('9');
  await expect(editor.getByLabel('% Utilidad del precio 1')).toHaveValue('15.2');
  await editor.getByLabel('Precio de compra', { exact: true }).fill('10');
  await editor.getByLabel('% Utilidad del precio 1').fill('50');
  await expect(editor.getByLabel('Precio venta neto 1')).toHaveValue('15.00');
  // From 10 pieces on, each one costs 12.50.
  await editor.getByLabel('Precio venta neto 2').fill('12.50');
  await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('desde cuántas unidades');
  await editor.getByLabel('Unidades por mayoreo 2').fill('10');
  await editor.getByLabel('Categoría', { exact: false }).fill('Bebidas');
  await editor.getByLabel('Departamento (opcional)').fill('Refrigerador');
  if (process.env.SHOT_P) await page.screenshot({ path: `${process.env.SHOT_P}-form.png` });
  await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('«Jugo de prueba» se dio de alta.')).toBeVisible();
  await expect(list).toHaveCount(1);
  await expect(list).toContainText('$15.00');
  await expect(list).toContainText('Desde 10 pzas: $12.50');

  const filter = page.getByLabel('Categoría', { exact: true });
  await filter.selectOption('Sin categoría');
  await expect(list).toHaveCount(0);
  await filter.selectOption('Bebidas');
  await expect(list).toHaveCount(1);
  await page.getByRole('button', { name: 'Modificar Jugo de prueba' }).click();
  await expect(editor.getByLabel('Categoría (opcional)')).toHaveValue('Bebidas');
  await expect(editor.getByLabel('Departamento (opcional)')).toHaveValue('Refrigerador');
  await editor.getByLabel('Descripción').fill('Jugo de mango');
  await editor.getByLabel('Precio venta neto 1').fill('18.50');
  await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('«Jugo de mango» quedó guardado.')).toBeVisible();
  await expect(list).toContainText('$18.50');
  if (process.env.SHOT_P) await page.screenshot({ path: `${process.env.SHOT_P}-list.png` });
  await filter.selectOption('Todas');

  await page.getByLabel('Departamento', { exact: true }).selectOption('Sin departamento');
  await expect(list).toHaveCount(0);
  await page.getByLabel('Departamento', { exact: true }).selectOption('Todos');
  // Choosing a category in use brings its department.
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  await editor.getByLabel('Categoría (opcional)').fill('bebidas');
  await expect(editor.getByLabel('Departamento (opcional)')).toHaveValue('Refrigerador');
  await editor.getByRole('button', { name: 'Cancelar' }).click();

  // On a phone the page does not overflow and the form fits.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Eliminar Jugo de mango' }).click();
  await expect(editor.getByRole('heading', { name: 'Eliminar producto' })).toBeVisible();
  await editor.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Modificar Jugo de mango' }).click();
  await expect(editor).toBeVisible();
  if (process.env.SHOT_P) await page.screenshot({ path: `${process.env.SHOT_P}-phone.png` });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBeTruthy();
  await editor.getByRole('button', { name: 'Cancelar' }).click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();

  // The cashier sells it with the new price.
  const login2 = async (name: string) => {
    await page.getByLabel('Usuario', { exact: true }).fill(name);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  };
  await login2(username);
  await page.getByLabel('Selecciona tu caja', { exact: true }).selectOption('1');
  await page.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  // Cashiers also manage products, without the import nor everyone's sales.
  await page.getByRole('button', { name: 'Productos', exact: true }).click();
  await page.getByRole('button', { name: 'Modificar Jugo de mango' }).click();
  await editor.getByLabel('Descripción').fill('Jugo de mango 1 L');
  await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('«Jugo de mango 1 L» quedó guardado.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Importar catálogo de SICAR' })).toHaveCount(0);
  await expect(page.getByText('Ventas registradas en Mostrador')).toHaveCount(0);
  if (process.env.SHOT_P) await page.screenshot({ path: `${process.env.SHOT_P}-cashier.png` });
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  await expect(page.getByLabel('Código del producto')).toBeFocused();
  await page.keyboard.type('7509999');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pos-lines tbody tr')).toContainText('Jugo de mango');
  await expect(page.locator('.pos-total strong')).toHaveText('$18.50');
  // Wholesale: with 9 pieces the normal price, with 10 all of them at the wholesale one.
  // An Enter right after a scan belongs to the scanner, so wait like a person would.
  await page.waitForTimeout(150);
  await page.keyboard.press('F5');
  await page.getByLabel('Cantidad de piezas').fill('9');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pos-total strong')).toHaveText('$166.50');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pos-total strong')).toHaveText('$125.00');
  await expect(page.locator('.pos-lines tbody tr')).toContainText('Mayoreo');
  await expect(page.locator('.pos-lines tbody tr')).toContainText('$12.50');
  if (process.env.SHOT_P) await page.screenshot({ path: `${process.env.SHOT_P}-sale.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Terminar venta/ }).click();
  await expect(page.getByRole('dialog', { name: 'Venta registrada' })).toContainText('$125.00');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Regresar al menú' }).click();
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();

  await login2('cesar');
  await page.getByLabel('Sucursal', { exact: true }).selectOption(branch.id);
  await page.getByRole('button', { name: 'Productos', exact: true }).click();
  await page.getByRole('button', { name: 'Eliminar Jugo de mango 1 L' }).click();
  await editor.getByRole('button', { name: 'Sí, eliminar' }).click();
  await expect(page.getByText('«Jugo de mango 1 L» se eliminó.')).toBeVisible();
  await expect(list).toHaveCount(0);
});
