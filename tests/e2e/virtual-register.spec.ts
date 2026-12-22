import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { sicarFile, sicarRow } from '../xls-fixture';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';

test('caja virtual: el administrador solo ve cajas libres y, con todas ocupadas, vende en la virtual', async ({
  page,
  browser,
}) => {
  const suffix = randomUUID().slice(0, 8);
  const signIn = async (username: string) => ({
    Authorization: `Bearer ${
      (
        await (
          await page.request.post(`${api}/api/v1/auth/login`, { data: { username, password } })
        ).json()
      ).access_token
    }`,
  });
  const headers = await signIn('cesar');
  const branch = await (
    await page.request.post(`${api}/api/v1/branches`, {
      headers,
      data: { name: `Virtual ${suffix}`, register_count: 3, supplier_register: 3 },
    })
  ).json();
  for (const [username, role] of [
    [`gerente-${suffix}`, 'admin'],
    [`uno-${suffix}`, 'employee'],
    [`dos-${suffix}`, 'employee'],
    [`tres-${suffix}`, 'employee'],
    [`cuatro-${suffix}`, 'employee'],
  ])
    expect(
      (
        await page.request.post(`${api}/api/v1/users`, {
          headers,
          data: { username, name: username, role, branch_id: branch.id, password },
        })
      ).ok(),
    ).toBeTruthy();
  const file = sicarFile([sicarRow('7501', '', 'Coca cola', '43.000000')]);
  const importing = (query: string) =>
    page.request.post(`${api}/api/v1/products/import?branch_id=${branch.id}&${query}`, {
      headers: { ...headers, 'Content-Type': 'application/vnd.ms-excel' },
      data: file,
    });
  const { preview_hash } = await (await importing('mode=preview')).json();
  expect(
    (
      await importing(`mode=confirm&operation_id=${randomUUID()}&preview_hash=${preview_hash}`)
    ).ok(),
  ).toBeTruthy();
  // An employee takes a register from another device.
  const take = async (username: string, register_number: number) => {
    const r = await page.request.post(`${api}/api/v1/registers/select`, {
      headers: await signIn(username),
      data: { branch_id: branch.id, register_number },
    });
    expect(r.ok()).toBeTruthy();
  };

  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(`gerente-${suffix}`);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  const register = page.getByLabel('Caja de trabajo', { exact: true }),
    options = register.locator('option');
  // Nobody holds a register: all of them, without the virtual one.
  await expect(options).toHaveText(['Sin caja', 'Caja 1', 'Caja 2', 'Caja 3 · Proveedores']);
  await take(`uno-${suffix}`, 1);
  await take(`dos-${suffix}`, 2);
  await register.focus();
  await expect(options).toHaveText(['Sin caja', 'Caja 3 · Proveedores']);
  await take(`tres-${suffix}`, 3);
  await register.blur();
  await register.focus();
  await expect(options).toHaveText(['Sin caja', 'Caja virtual 4']);
  await register.selectOption('4');
  await expect(register).toHaveValue('4');
  await expect(register).toBeEnabled();

  // An employee arriving now is told that every register is taken; the virtual one is not offered.
  const other = await browser.newContext(),
    late = await other.newPage();
  await late.goto('/');
  await late.getByLabel('Usuario', { exact: true }).fill(`cuatro-${suffix}`);
  await late.getByLabel('Contraseña', { exact: true }).fill(password);
  await late.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(late.getByText('Todas las cajas están ocupadas', { exact: false })).toBeVisible();
  await expect(late.getByLabel('Selecciona tu caja', { exact: true }).locator('option')).toHaveText(
    ['Seleccionar…'],
  );
  await expect(late.getByRole('button', { name: 'Entrar a esta caja' })).toBeDisabled();
  if (process.env.SHOT) await late.screenshot({ path: process.env.SHOT });
  await other.close();

  // With the virtual register the administrator gets the selling menu and sells.
  await page.getByRole('button', { name: 'Ventas', exact: true }).click();
  await expect(page.getByLabel('Código del producto')).toBeFocused();
  await page.keyboard.type('7501');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pos-total strong')).toHaveText('$43.00');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Cobrar' })).toBeVisible();
  await page.keyboard.type('50');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Venta registrada' })).toBeVisible();
  await expect
    .poll(async () => {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chihuahua' }).format(
        new Date(Date.now() - 5 * 3_600_000),
      );
      const r = await page.request.get(`${api}/api/v1/sales?branch_id=${branch.id}&date=${day}`, {
        headers,
      });
      return JSON.stringify(await r.json());
    })
    .toContain('"register_number":4');
});
