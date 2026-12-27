import { test, expect, type Page } from '@playwright/test';
const password = 'ShiftTrack-demo-2026!';
async function settings(page: Page, username: string) {
  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
  const skip = page.getByRole('button', { name: 'Continuar sin caja', exact: true });
  if (await skip.isVisible().catch(() => false)) await skip.click();
  const entry = page.getByRole('button', { name: 'Configuración', exact: true });
  if (!(await entry.isVisible()))
    await page.getByRole('button', { name: /^Menú de (súper )?administrador/ }).click();
  await entry.click();
}
test('el dueño ve qué falta, elige la frecuencia y respalda; un administrador no ve la tarjeta', async ({
  page,
}) => {
  const state = {
    missing: ['GOOGLE_CLIENT_ID'],
    redirect_uri: 'https://ejemplo.test/api/v1/backups/google/callback',
    connected: false,
    google_account: null as string | null,
    folder_url: null as string | null,
    frequency: 'weekly',
    keep: 8,
    next_at: null as string | null,
    last_ok_at: null as string | null,
    runs: [] as object[],
  };
  const posted: unknown[] = [];
  await page.route('**/api/v1/backups', (route) => route.fulfill({ json: state }));
  await page.route('**/api/v1/backups/settings', async (route) => {
    const body = route.request().postDataJSON();
    posted.push(body);
    state.frequency = body.frequency;
    await route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/v1/backups/run', async (route) => {
    posted.push('run');
    await route.fulfill({ status: 202, json: { id: 'x' } });
  });
  await settings(page, 'cesar');
  const card = page.locator('section.card', {
    has: page.getByRole('heading', { name: 'Respaldos en Google Drive' }),
  });
  await expect(card).toContainText('GOOGLE_CLIENT_ID');
  await expect(card).toContainText(state.redirect_uri);
  await expect(card.getByRole('button', { name: 'Conectar Google Drive' })).toBeDisabled();
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/falta.png` });

  Object.assign(state, {
    missing: [],
    connected: true,
    google_account: 'dueno@example.com',
    folder_url: 'https://drive.google.com/drive/folders/x',
    next_at: '2030-01-08T10:00:00Z',
    last_ok_at: '2030-01-01T10:00:00Z',
    runs: [
      {
        id: '1',
        kind: 'scheduled',
        status: 'ok',
        started_at: '2030-01-01T10:00:00Z',
        finished_at: '2030-01-01T10:00:05Z',
        file_name: 'Mostrador 2030-01-01 0400.respaldo',
        size_bytes: '2500000',
        error_message: null,
        photos_status: 'ok',
        photos_total: 12,
        photos_error: null,
      },
    ],
  });
  // Coming back from Google's tab refreshes the card.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card).toContainText('dueno@example.com');
  await expect(card).toContainText('12 fotos de productos');
  await card.getByLabel('Frecuencia').selectOption('biweekly');
  await expect(card.getByLabel('Frecuencia')).toHaveValue('biweekly');
  await card.getByRole('button', { name: 'Respaldar ahora' }).click();
  await expect.poll(() => posted).toEqual([{ frequency: 'biweekly' }, 'run']);
  if (process.env.SHOTS) {
    await card.screenshot({ path: `${process.env.SHOTS}/conectado.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await card.screenshot({ path: `${process.env.SHOTS}/telefono.png` });
    await page.setViewportSize({ width: 1280, height: 720 });
  }
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await settings(page, 'admin');
  await expect(page.getByRole('heading', { name: 'Conexiones con IA' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Respaldos en Google Drive' })).toHaveCount(0);
});
