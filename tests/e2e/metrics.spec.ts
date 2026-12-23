import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
const adminUrl =
  process.env.MIGRATION_DATABASE_URL ||
  'postgresql://shifttrack:shifttrack_local_only@127.0.0.1:5432/shifttrack';

test('métricas: resumen, pestañas, registros detrás de una cifra y celular', async ({ page }) => {
  const suffix = randomUUID().slice(0, 8);
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  const branch = await (
    await page.request.post(`${api}/api/v1/branches`, {
      headers,
      data: { name: `Métricas ${suffix}`, register_count: 2, supplier_register: 2 },
    })
  ).json();
  const person = await (
    await page.request.post(`${api}/api/v1/users`, {
      headers,
      data: {
        username: `caja-${suffix}`,
        name: 'Rosa Prueba',
        role: 'employee',
        branch_id: branch.id,
        password,
      },
    })
  ).json();
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  // Three cuts short in the last finished days, and one today that must stay out of the period.
  await db.query(
    `INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,
       declared_cents,expected_cents,difference_cents,occurred_at)
     SELECT $1,gen_random_uuid(),$2,1,
       ((now() AT TIME ZONE 'America/Chihuahua')-interval '5 hours')::date-n,'Mañana',
       CASE WHEN n=0 THEN 77700 ELSE 100000 END,0,90000,100000,CASE WHEN n=0 THEN 0 ELSE -10000 END,now()-n*interval '1 day'
     FROM generate_series(0,3) n`,
    [branch.id, person.id],
  );
  await db.end();

  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill('cesar');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByLabel('Sucursal', { exact: true }).selectOption(branch.id);
  const asked: string[] = [];
  page.on('request', (r) => r.url().includes('/metrics?') && asked.push(r.url()));
  await page.getByRole('button', { name: 'Métricas', exact: true }).click();
  await expect(page.locator('.mt-stat').first()).toContainText('$3,000.00');
  await expect(page.locator('.mt-today')).toContainText('$777.00 en 1 corte');

  // From a sentence to its records, and back.
  await page.getByRole('button', { name: /Rosa Prueba lleva 3 faltantes en 3 conteos/ }).click();
  await expect(page.locator('.rp-table tbody tr')).toHaveCount(3);
  await expect(page.locator('.rp-table tbody')).toContainText('Faltan $100.00');
  await page.getByRole('button', { name: 'Volver a Métricas' }).click();
  await expect(page.getByRole('heading', { name: 'Lo que cambió' })).toBeVisible();

  // Every tab of the summary is already here: no new request.
  const tabs = page.getByRole('group', { name: 'Tema' });
  expect(asked.length).toBe(1);
  for (const [name, heading] of [
    ['Ventas', 'Ventas por día'],
    ['Compras', 'Proveedores'],
    ['Personal', 'Precisión de cortes'],
    ['Dinero', 'Faltantes y sobrantes'],
  ]) {
    await tabs.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
  expect(asked.length).toBe(1);

  // A bar opens the records of its day.
  await tabs.getByRole('button', { name: 'Ventas', exact: true }).click();
  await page.locator('.mt-chart rect.mt-hit').last().click();
  await page.getByRole('button', { name: 'Ver registros' }).click();
  await expect(page.locator('.rp-table tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: 'Volver a Métricas' }).click();

  // On a phone everything fits, and only the main section starts open.
  await page.setViewportSize({ width: 390, height: 844 });
  await tabs.getByRole('button', { name: 'Personal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Tareas cumplidas' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await page.getByLabel('Periodo').selectOption('7');
  await expect(page.getByRole('button', { name: 'Puntualidad' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
