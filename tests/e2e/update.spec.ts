import { test, expect } from '@playwright/test';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
const worker = 'apps/web/dist/sw.js',
  password = 'ShiftTrack-demo-2026!';

test('una versión nueva entra sola, pero nunca mientras alguien trabaja', async ({ page }) => {
  test.setTimeout(120_000);
  const original = await readFile(worker, 'utf8');
  const waiting = () =>
    page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting);
  const publish = async (name: string) => {
    await appendFile(worker, `\n// ${name}`);
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())!.update();
    });
    await expect.poll(waiting).toBe(true);
  };
  try {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.getByLabel('Usuario', { exact: true }).fill('cesar');
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
    await page.evaluate(() => ((window as any).same = true));
    const same = () => page.evaluate(() => !!(window as any).same).catch(() => false);

    // Signed in here, and also when only another window of this browser is.
    await publish('uno');
    await page.waitForTimeout(23_000);
    expect(await same()).toBe(true);
    const other = await page.context().newPage();
    await other.goto('/');
    await other.waitForTimeout(3_000);
    expect(await same()).toBe(true);
    expect(await waiting()).toBe(true);
    await other.close();

    // At the sign-in screen it waits for a quiet moment and enters.
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await expect(page.getByLabel('Usuario', { exact: true })).toBeVisible();
    expect(await same()).toBe(true);
    await expect.poll(same, { timeout: 30_000 }).toBe(false);
    await expect(page.getByLabel('Usuario', { exact: true })).toBeVisible();
    await expect.poll(waiting).toBe(false);
  } finally {
    await writeFile(worker, original);
  }
});
