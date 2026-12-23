import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
const password = 'ShiftTrack-demo-2026!',
  api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';

test('actualización: sin cambios no se descarga otra vez y se pausa con la ventana oculta', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8),
    username = `caja-${suffix}`;
  const token = (
    await (
      await page.request.post(`${api}/api/v1/auth/login`, { data: { username: 'cesar', password } })
    ).json()
  ).access_token;
  const post = async (path: string, data: any) => {
    const r = await page.request.post(`${api}/api/v1${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      data,
    });
    expect(r.ok()).toBeTruthy();
    return r.json();
  };
  const branch_id = (
    await post('/branches', { name: `Copia ${suffix}`, register_count: 2, supplier_register: 2 })
  ).id;
  await post('/users', { username, name: 'Caja prueba', role: 'employee', branch_id, password });

  // Every refresh: whether it was asked with a copy, and whether it came back empty.
  const seen: { copy: boolean; unchanged: boolean; suppliers?: string[] }[] = [];
  page.on('response', async (r) => {
    if (!r.url().includes('/snapshot?')) return;
    const body = await r.json().catch(() => null);
    if (body)
      seen.push({
        copy: r.url().includes('&copy='),
        unchanged: !!body.unchanged,
        suppliers: body.suppliers?.map((s: any) => s.company),
      });
  });
  const focus = async () => {
    const before = seen.length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => seen.length).toBeGreaterThan(before);
    await page.waitForTimeout(400);
    return seen[seen.length - 1];
  };
  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByLabel('Selecciona tu caja', { exact: true }).selectOption('2');
  await page.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  await page.waitForTimeout(1500);
  await focus();
  expect(await focus()).toMatchObject({ copy: true, unchanged: true });

  // Something new on the server arrives whole, and only once.
  const db = new pg.Client({
    connectionString:
      process.env.MIGRATION_DATABASE_URL ||
      'postgresql://shifttrack:shifttrack_local_only@127.0.0.1:5432/shifttrack',
  });
  await db.connect();
  await db.query(
    "INSERT INTO suppliers(branch_id,id,company) VALUES($1,gen_random_uuid(),'Botanas Nuevas')",
    [branch_id],
  );
  await db.end();
  const fresh = await focus();
  expect(fresh.unchanged).toBe(false);
  expect(fresh.suppliers).toContain('Botanas Nuevas');
  expect(await focus()).toMatchObject({ copy: true, unchanged: true });

  // Something captured here is confirmed, shown and kept, even without Internet.
  await page.getByRole('button', { name: 'Faltantes', exact: true }).click();
  await page.getByLabel('Producto', { exact: true }).fill('Hielo en bolsa');
  await page.getByRole('button', { name: 'Registrar faltante' }).click();
  await expect(page.getByText('Hielo en bolsa').first()).toBeVisible();
  await focus();
  await focus();
  await expect(page.getByText('Hielo en bolsa').first()).toBeVisible();
  await page.context().setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(500);
  await expect(page.getByText('Hielo en bolsa').first()).toBeVisible();
  await page.context().setOffline(false);
  await expect.poll(async () => (await focus()).unchanged, { timeout: 20_000 }).toBe(true);

  // Hidden, it stops asking; seen again, it catches up at once.
  const hide = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  const asked = seen.length;
  await page.waitForTimeout(33_000);
  expect(seen.length).toBe(asked);
  await hide(false);
  await expect.poll(() => seen.length).toBeGreaterThan(asked);
});
