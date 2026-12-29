import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
const shot = (page: Page, name: string) =>
  process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined;
const poster = async (name: string, text: string, color: string) => ({
  name: `${name}.png`,
  mimeType: 'image/png',
  buffer: await sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
      <rect width="1920" height="1080" fill="${color}"/>
      <text x="960" y="600" font-size="190" font-family="sans-serif" font-weight="bold" fill="#fff" text-anchor="middle">${text}</text>
    </svg>`),
  )
    .png()
    .toBuffer(),
});

test('promociones: vincular la televisión, pasar las imágenes y cambiarlas desde Mostrador', async ({
  page,
  browser,
}) => {
  const suffix = randomUUID().slice(0, 8),
    username = `promo-${suffix}`;
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  const post = async (path: string, data: object) => {
    const r = await page.request.post(`${api}/api/v1${path}`, { headers, data });
    expect(r.ok(), await r.text()).toBeTruthy();
    return r.json();
  };
  const branch = await post('/branches', {
    name: `Promos ${suffix}`,
    register_count: 1,
    supplier_register: 1,
  });
  await post('/users', { username, name: 'Jefa', role: 'admin', branch_id: branch.id, password });

  // The television: its own browser, with a clock that runs faster than waiting for real.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await context.newPage();
  await tv.clock.install();
  const failures: string[] = [];
  tv.on('pageerror', (e) => failures.push(e.message));
  await tv.goto('/tv');
  const code = tv.locator('#notice strong');
  await expect(code).toHaveText(/^\d{3} \d{3}$/);
  await shot(tv, 'tv-codigo');

  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByRole('button', { name: 'Promociones', exact: true }).click();
  await page.getByLabel('Código de la televisión').fill((await code.textContent())!);
  await page.getByLabel('Nombre', { exact: true }).fill('Entrada');
  await page.getByRole('button', { name: 'Vincular televisión' }).click();
  await expect(page.getByText('Televisión vinculada.')).toBeVisible();
  await tv.clock.runFor(5000);
  await expect(tv.locator('#notice')).toContainText('Todavía no hay promociones');

  await page
    .getByLabel('Elegir imágenes de promociones')
    .setInputFiles([
      await poster('Refrescos', '2 x 1 REFRESCOS', '#b91c1c'),
      await poster('Botanas', 'BOTANAS $20', '#1d4ed8'),
    ]);
  await expect(page.getByText('Se agregaron 2 promociones.')).toBeVisible();
  const items = page.locator('.promotion-list li');
  await expect(items).toHaveCount(2);
  const small = items.first().locator('img');
  await expect.poll(() => small.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(480);
  await page.getByRole('button', { name: 'Bajar Refrescos' }).click();
  await expect(items.first()).toHaveAttribute('aria-label', 'Botanas');
  await items.first().getByLabel('Duración').selectOption('5');
  await expect(items.first().getByLabel('Duración')).toBeEnabled();
  await shot(page, 'admin');

  const list = await (
    await page.request.get(`${api}/api/v1/promotions?branch_id=${branch.id}`, { headers })
  ).json();
  const [snacks, soda] = list.promotions;
  expect([snacks.name, snacks.seconds, soda.name]).toEqual(['Botanas', 5, 'Refrescos']);
  const onScreen = tv.locator('#slides img.shown');
  // It finds out by itself, without touching it.
  await tv.clock.runFor(31_000);
  await expect(onScreen).toHaveAttribute('src', snacks.image);
  await expect(tv.locator('#notice')).toBeEmpty();
  await tv.clock.runFor(5100);
  await expect(onScreen).toHaveAttribute('src', soda.image);
  // What is painted, not only what is loaded: the red of the soda poster.
  await expect(onScreen).toHaveCSS('opacity', '1');
  const [red, green, blue] = await sharp(
    await tv.screenshot({ clip: { x: 9, y: 9, width: 1, height: 1 } }),
  )
    .removeAlpha()
    .raw()
    .toBuffer();
  expect(red > 150 && green < 60 && blue < 60).toBe(true);
  await shot(tv, 'tv-promocion');
  await tv.clock.runFor(10_100);
  await expect(onScreen).toHaveAttribute('src', snacks.image);
  // Without Internet it goes on with what it has.
  await context.setOffline(true);
  await tv.clock.runFor(5100);
  await expect(onScreen).toHaveAttribute('src', soda.image);
  await context.setOffline(false);

  await page.getByRole('button', { name: 'Eliminar Refrescos' }).click();
  await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await expect(items).toHaveCount(1);
  await tv.clock.runFor(36_000);
  await expect(onScreen).toHaveAttribute('src', snacks.image);
  // Turned off and on: it does not ask for the code again.
  await tv.reload();
  await expect(onScreen).toHaveAttribute('src', snacks.image);
  await expect(page.locator('.ai-list li')).toContainText('Encendida');

  await page.getByRole('button', { name: 'Desvincular' }).click();
  await page
    .getByRole('group', { name: '¿Dejar de usar esta televisión?' })
    .getByRole('button', { name: 'Desvincular' })
    .click();
  await expect(page.getByText('Todavía no hay televisiones vinculadas.')).toBeVisible();
  await tv.clock.runFor(31_000);
  await expect(code).toHaveText(/^\d{3} \d{3}$/);
  await expect(onScreen).toHaveCount(0);
  expect(failures).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.waitForTimeout(process.env.SHOTS ? 600 : 0);
  await shot(page, 'admin-telefono');
  await context.close();
});
