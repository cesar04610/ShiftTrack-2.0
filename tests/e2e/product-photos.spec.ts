import { test, expect, devices, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
const shot = (page: Page, name: string) =>
  process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined;
// A red can on a grey counter, as a phone would take it.
const can = () =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600">
      <rect width="1200" height="1600" fill="#77797c"/><rect y="1150" width="1200" height="450" fill="#8d8a84"/>
      <rect x="400" y="450" width="400" height="800" rx="50" fill="#c4161c"/>
      <rect x="430" y="430" width="340" height="50" rx="20" fill="#d9d9d9"/>
      <text x="600" y="880" font-size="130" font-family="sans-serif" font-weight="bold" fill="#fff" text-anchor="middle">COLA</text>
    </svg>`),
  )
    .jpeg()
    .toBuffer();

test('foto de producto: inventario en teléfono, Productos y la tienda en línea', async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  const suffix = randomUUID().slice(0, 8),
    slug = `fotos-${suffix}`;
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
    name: `Fotos ${suffix}`,
    register_count: 2,
    supplier_register: 2,
  });
  for (const [clave, description] of [
    ['7501', 'Cola lata'],
    ['7502', 'Cola botella'],
  ])
    await post('/products', {
      branch_id: branch.id,
      operation_id: randomUUID(),
      product: {
        clave,
        description,
        price_cents: 1800,
        cost_mills: 0,
        bulk: false,
        vat: false,
        ieps: false,
        pack_pieces: 1,
        cost_per_pack: false,
      },
    });
  await post('/orders/settings', {
    branch_id: branch.id,
    enabled: true,
    slug,
    phone: '6141234567',
    colonies: [{ name: 'Centro', fee_cents: 0 }],
    min_order_cents: 0,
    opens: '00:00',
    closes: '23:59',
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    card: false,
    excluded_words: '',
    privacy_notice: 'Solo para entregar tu pedido.',
  });
  await post('/users', {
    username: `fotos-${suffix}`,
    name: 'Fulanito',
    role: 'employee',
    branch_id: branch.id,
    password,
  });
  const file = { name: 'foto.jpg', mimeType: 'image/jpeg', buffer: await can() };
  const signIn = async (p: Page, username: string) => {
    await p.goto('/');
    await p.getByLabel('Usuario', { exact: true }).fill(username);
    await p.getByLabel('Contraseña', { exact: true }).fill(password);
    await p.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  };

  // An employee counting on a phone.
  const mobile = await (await browser.newContext(phone)).newPage();
  await signIn(mobile, `fotos-${suffix}`);
  await mobile.getByLabel('Selecciona tu caja', { exact: true }).selectOption('1');
  await mobile.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  await mobile.getByRole('button', { name: 'Abrir menú' }).click();
  await mobile.getByRole('button', { name: 'Inventario', exact: true }).click();
  await mobile.getByLabel('O busca el producto por nombre o clave').fill('7501');
  await mobile.getByRole('button', { name: /Cola lata/ }).click();
  await expect(mobile.getByRole('button', { name: 'Tomar foto' })).toBeVisible();
  await mobile.getByLabel('Tomar foto del producto').setInputFiles(file);
  await expect(mobile.getByLabel('Sin fondo')).toBeChecked({ timeout: 60_000 });
  await shot(mobile, 'inventario');
  await mobile.getByRole('button', { name: 'Guardar foto' }).click();
  await expect(mobile.getByText('Foto guardada.')).toBeVisible();

  // An administrator in Productos, on a computer.
  await signIn(page, 'cesar');
  await page.getByLabel('Sucursal', { exact: true }).selectOption(branch.id);
  await page.getByRole('button', { name: 'Productos', exact: true }).click();
  const list = page.locator('.product-list tbody tr'),
    editor = page.locator('dialog.product-dialog');
  await expect(list).toHaveCount(2);
  await page.getByLabel('Foto', { exact: true }).selectOption('Sin foto');
  await expect(list).toHaveCount(1);
  await page.getByRole('button', { name: 'Modificar Cola botella' }).click();
  await editor.getByLabel('Elegir foto del producto').setInputFiles(file);
  await editor.getByLabel('Con fondo').check({ timeout: 60_000 });
  await shot(page, 'productos');
  await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('«Cola botella» quedó guardado.')).toBeVisible();
  await page.getByLabel('Foto', { exact: true }).selectOption('Con foto');
  await expect(list.locator('img')).toHaveCount(2);
  await page.getByRole('button', { name: 'Modificar Cola botella' }).click();
  await editor.getByRole('button', { name: 'Quitar foto' }).click();
  await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(list).toHaveCount(1);

  // The customer: white around the can, and the photo opens large.
  const shop = await (await browser.newContext(phone)).newPage();
  await shop.goto(`/pedir/${slug}`);
  await shop.getByLabel('¿Qué necesitas?').fill('una cola');
  await shop.getByRole('button', { name: 'Buscar' }).click();
  const photo = shop.getByRole('button', { name: 'Ver foto de Cola lata' });
  await expect(photo).toBeVisible();
  await shot(shop, 'cliente');
  await photo.click();
  const large = shop.getByRole('dialog').getByRole('img');
  await expect(large).toBeVisible();
  const saved = await page.request.get(new URL((await large.getAttribute('src'))!, api).href);
  const { data, info } = await sharp(await saved.body())
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixel = (x: number, y: number) =>
    [...data.subarray((y * info.width + x) * info.channels)].slice(0, 3);
  expect([info.width, info.height]).toEqual([700, 700]);
  for (const v of pixel(20, 350)) expect(v).toBeGreaterThan(245);
  const [r, g] = pixel(350, 550);
  expect(r - g).toBeGreaterThan(100);
  await shot(shop, 'cliente-grande');
  await shop.getByRole('button', { name: 'Cerrar' }).click();
  await expect(large).toBeHidden();
});
