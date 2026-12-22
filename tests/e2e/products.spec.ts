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
  await editor.getByRole('button', { name: 'Guardar producto' }).click();
  await expect(editor.getByRole('alert')).toContainText('Escribe la descripción.');
  await editor.getByLabel('Descripción').fill('Jugo de prueba');
  await editor.getByLabel('Precio de compra', { exact: false }).fill('10');
  await editor.getByLabel('Ganancia %').fill('50');
  await expect(editor.getByLabel('Precio de venta', { exact: true })).toHaveValue('15.00');
  if (process.env.SHOT_P) await page.screenshot({ path: `${process.env.SHOT_P}-form.png` });
  await editor.getByRole('button', { name: 'Guardar producto' }).click();
  await expect(page.getByText('«Jugo de prueba» se dio de alta.')).toBeVisible();
  await expect(list).toHaveCount(1);
  await expect(list).toContainText('$15.00');

  await page.getByRole('button', { name: 'Modificar Jugo de prueba' }).click();
  await editor.getByLabel('Descripción').fill('Jugo de mango');
  await editor.getByLabel('Precio de venta', { exact: true }).fill('18.50');
  await editor.getByRole('button', { name: 'Guardar producto' }).click();
  await expect(page.getByText('«Jugo de mango» quedó guardado.')).toBeVisible();
  await expect(list).toContainText('$18.50');
  if (process.env.SHOT_P) await page.screenshot({ path: `${process.env.SHOT_P}-list.png` });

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
  await expect(page.getByRole('button', { name: 'Productos', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  await expect(page.getByLabel('Código del producto')).toBeFocused();
  await page.keyboard.type('7509999');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pos-lines tbody tr')).toContainText('Jugo de mango');
  await expect(page.locator('.pos-total strong')).toHaveText('$18.50');
  await page.getByRole('button', { name: 'Regresar al menú' }).click();
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();

  await login2('cesar');
  await page.getByLabel('Sucursal', { exact: true }).selectOption(branch.id);
  await page.getByRole('button', { name: 'Productos', exact: true }).click();
  await page.getByRole('button', { name: 'Eliminar Jugo de mango' }).click();
  await editor.getByRole('button', { name: 'Sí, eliminar' }).click();
  await expect(page.getByText('«Jugo de mango» se eliminó.')).toBeVisible();
  await expect(list).toHaveCount(0);
});
