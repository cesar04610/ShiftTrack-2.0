import { test, expect, devices, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { sicarFile, sicarRow } from '../xls-fixture';
// The library is CommonJS: its names are not visible to an import in Node.
const { BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource } = createRequire(
  import.meta.url,
)('@zxing/library') as typeof import('@zxing/library');
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
// Only when someone wants to look at the screens: SHOTS=/folder.
const shot = (page: Page, name: string) =>
  process.env.SHOTS
    ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })
    : undefined;

test('pedido a domicilio: configurar, pedir, sustituir, entregar con QR y cobrar', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  const suffix = randomUUID().slice(0, 8);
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
    name: `Domicilio ${suffix}`,
    register_count: 2,
    supplier_register: 2,
  });
  for (const [username, role] of [
    [`dueno-${suffix}`, 'admin'],
    [`caja-${suffix}`, 'employee'],
  ])
    await post('/users', {
      username,
      name: `${role} ${suffix}`,
      role,
      branch_id: branch.id,
      password,
    });
  const row = (r: string[], stock: string) => r.map((v, i) => (i === 14 ? stock : v));
  const file = sicarFile([
    row(sicarRow('750201', '', 'LECHE LALA ENTERA 1 LT', '29.000000'), '8.0000'),
    row(sicarRow('750202', '', 'LECHE ALPURA ENTERA 1 LT', '31.000000'), '8.0000'),
    row(sicarRow('750203', '', 'CREMA DENTAL COLGATE 100 ML', '42.000000'), '5.0000'),
    row(sicarRow('1000', '', 'TORTILLA DE MAIZ KG', '26.000000', { bulk: true }), '20.0000'),
  ]);

  // Administrador: catálogo con existencias y configuración.
  const signIn = async (p: Page, username: string) => {
    await p.goto('/');
    await p.getByLabel('Usuario', { exact: true }).fill(username);
    await p.getByLabel('Contraseña', { exact: true }).fill(password);
    await p.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  };
  await signIn(page, `dueno-${suffix}`);
  await page.getByRole('button', { name: 'Productos', exact: true }).first().click();
  await page.getByRole('button', { name: 'Importar catálogo de SICAR' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Importar también existencias').check();
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'articulos.xls', mimeType: 'application/vnd.ms-excel', buffer: file });
  await dialog.getByRole('button', { name: /Revisar|Vista previa/ }).click();
  await expect(dialog.getByText('Se reemplazará la existencia de 4 productos')).toBeVisible();
  await shot(page, '01-importar');
  // Quitar la casilla obliga a revisar de nuevo.
  await dialog.getByLabel('Importar también existencias').uncheck();
  await expect(dialog.getByText('Se reemplazará la existencia')).toHaveCount(0);
  await dialog.getByLabel('Importar también existencias').check();
  await dialog.getByRole('button', { name: /Revisar|Vista previa/ }).click();
  await dialog.getByRole('button', { name: /Confirmar|Guardar|Reemplazar|Importar 4/ }).click();
  await expect(dialog.getByText('Se guardó la existencia de 4 productos.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cerrar' }).first().click();
  await page.getByRole('button', { name: 'Pedidos', exact: true }).click();
  await page.getByRole('button', { name: 'Configurar' }).click();
  const slug = `tienda-${suffix}`;
  await page.getByLabel('Dirección para los clientes').fill(slug);
  await page.getByLabel('Teléfono de la tienda').fill('614 123 4567');
  await page.getByLabel('Pedido mínimo a domicilio ($)').fill('30');
  await page.getByLabel('Recibe pedidos desde').fill('00:00');
  await page.getByLabel('Hasta', { exact: true }).fill('23:59');
  await page.getByLabel('Colonia 1', { exact: true }).fill('Centro');
  await page.getByLabel('Envío a la colonia 1 en pesos').fill('20');
  await page.getByLabel('Recibir pedidos de clientes').check();
  await shot(page, '02-configurar');
  await page.getByRole('button', { name: 'Guardar configuración' }).click();
  await expect(page.getByRole('region', { name: 'Nuevos' })).toBeVisible();

  // Cajera en otra computadora, cobrando en Ventas.
  const store = await (
    await browser.newContext({ viewport: { width: 1280, height: 800 } })
  ).newPage();
  await signIn(store, `caja-${suffix}`);
  await store.getByLabel('Selecciona tu caja', { exact: true }).selectOption('1');
  await store.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  await store.getByRole('button', { name: 'Ventas', exact: true }).click();
  const code = store.getByLabel('Código del producto');
  await expect(code).toBeVisible();

  // Cliente en su teléfono, sin asistente: la búsqueda escrita.
  const client = await browser.newContext({
    ...phone,
    geolocation: { latitude: 28.632996, longitude: -106.0691, accuracy: 12 },
  });
  const home = await client.newPage();
  await home.goto(`/pedir/${slug}`);
  await home.getByLabel('¿Qué necesitas?').fill('dos leches y medio kilo de tortillas');
  await home.getByRole('button', { name: 'Buscar' }).click();
  await expect(home.getByText('Elige cuál quieres:')).toBeVisible();
  await shot(home, '03-cliente-opciones');
  await home.getByRole('button', { name: 'Agregar LECHE LALA ENTERA 1 LT' }).click();
  await home.getByRole('button', { name: 'Agregar TORTILLA DE MAIZ KG' }).click();
  await home.getByRole('button', { name: /Ver mi pedido/ }).click();
  await home.getByLabel('Tu nombre').fill('María Pérez');
  await home.getByLabel('Teléfono (10 dígitos)').fill('614 555 0101');
  await home.getByLabel('Colonia').selectOption('Centro');
  await home.getByLabel('Calle').fill('Calle 5a');
  await home.getByLabel('Número', { exact: true }).fill('12');
  // Sin permiso se explica y se puede seguir con la dirección; con permiso se guarda el punto.
  await home.getByRole('button', { name: 'Agregar mi ubicación' }).click();
  await expect(home.getByText('Permite la ubicación en tu navegador')).toBeVisible();
  await client.grantPermissions(['geolocation']);
  await home.getByRole('button', { name: 'Agregar mi ubicación' }).click();
  await expect(home.getByText('Ubicación agregada')).toBeVisible();
  const pin = 'https://www.google.com/maps/search/?api=1&query=28.632996%2C-106.0691';
  await expect(home.getByRole('link', { name: 'Revisar en Google Maps' })).toHaveAttribute(
    'href',
    pin,
  );
  await home.getByLabel('Con cuánto pagas').fill('200');
  await expect(home.getByText('$91.00')).toBeVisible();
  await shot(home, '04-cliente-datos');
  await home.getByRole('button', { name: 'Enviar pedido a la tienda' }).click();
  await expect(home.getByRole('heading', { name: 'Recibimos tu pedido' })).toBeVisible();

  // El aviso llega encima de Ventas sin quitarle el foco a la cajera.
  await code.focus();
  await expect(store.getByText(/Nuevo pedido #1 de María Pérez/)).toBeVisible({ timeout: 25_000 });
  await expect(code).toBeFocused();
  await shot(store, '05-aviso-ventas');
  await store.locator('.order-banner').getByRole('button', { name: 'Ver' }).click();
  await store.getByRole('button', { name: /#1 María Pérez/ }).click();
  const detail = store.getByRole('dialog', { name: /Pedido #1/ });
  await expect(
    detail.getByRole('link', { name: 'Abrir ubicación en Google Maps' }),
  ).toHaveAttribute('href', pin);
  await shot(store, '05b-detalle');
  await detail.getByRole('button', { name: 'Aceptar y preparar' }).click();
  await expect(home.getByRole('heading', { name: 'Tu pedido está en proceso' })).toBeVisible({
    timeout: 20_000,
  });
  // No hay LALA: la cambia por Alpura y el cliente lo acepta.
  await detail.getByRole('button', { name: 'Cambiar productos o pesos' }).click();
  await detail.getByRole('button', { name: 'No hay LECHE LALA ENTERA 1 LT' }).click();
  await detail.getByLabel('Agregar o sustituir por otro producto').fill('alpura');
  await detail.getByRole('button', { name: /LECHE ALPURA/ }).click();
  await detail.getByRole('textbox', { name: /LECHE ALPURA/ }).fill('2');
  await shot(store, '06-sustituir');
  await detail.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(detail.getByRole('button', { name: 'Ya está listo' })).toBeDisabled();
  await expect(home.getByText('La tienda cambió tu pedido')).toBeVisible({ timeout: 20_000 });
  await shot(home, '07-cliente-cambios');
  await home.getByRole('button', { name: 'Aceptar cambios' }).click();
  await expect(home.getByText('La tienda cambió tu pedido')).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Ya está listo' })).toBeEnabled({
    timeout: 20_000,
  });
  await detail.getByRole('button', { name: 'Ya está listo' }).click();
  await expect(detail.getByRole('img', { name: 'Código QR para el repartidor' })).toBeVisible();
  await shot(store, '08-listo-qr');

  // Repartidor: abre lo que dice el QR en su propio teléfono.
  const picture = sharp(
    await detail.getByRole('img', { name: 'Código QR para el repartidor' }).screenshot(),
  ).greyscale();
  const { data, info } = await picture.raw().toBuffer({ resolveWithObject: true });
  const link = new QRCodeReader()
    .decode(
      new BinaryBitmap(
        new HybridBinarizer(
          new RGBLuminanceSource(new Uint8ClampedArray(data), info.width, info.height),
        ),
      ),
    )
    .getText();
  expect(link).toContain(`/entrega/${slug}#`);
  const courier = await (await browser.newContext({ ...phone })).newPage();
  await courier.goto(link);
  await expect(courier.getByText('Lleva de cambio $105.00')).toBeVisible();
  await expect(courier.getByRole('link', { name: 'Ubicación' })).toHaveAttribute('href', pin);
  await shot(courier, '09-repartidor');
  await courier.getByRole('button', { name: 'Ya voy en camino' }).click();
  await courier.getByRole('button', { name: 'Ya estoy afuera' }).click();
  await expect(home.getByRole('heading', { name: 'Ya estamos afuera de tu casa' })).toBeVisible({
    timeout: 20_000,
  });
  await shot(home, '10-cliente-afuera');
  await courier.getByRole('button', { name: 'Entregado y pagado' }).click();
  await expect(courier.getByText('Lleva el pago a la caja')).toBeVisible();
  await expect(home.getByRole('heading', { name: 'Pedido entregado' })).toBeVisible({
    timeout: 20_000,
  });

  // La cajera recibe el dinero: es una venta de su turno.
  await detail.getByRole('button', { name: 'Recibí el efectivo' }).click({ timeout: 20_000 });
  await expect(detail).toHaveCount(0);
  await shot(store, '11-tablero');
  await page.getByRole('button', { name: 'Productos', exact: true }).first().click();
  await expect(page.getByText('Pedido #1')).toBeVisible({ timeout: 15_000 });
  await shot(page, '12-ventas-admin');
  // En otro pedido la ubicación ya viene puesta, y se quita sola si cambia de casa.
  await home.getByRole('button', { name: 'Volver a la tienda' }).click();
  await home.getByLabel('¿Qué necesitas?').fill('2 leches');
  await home.getByRole('button', { name: 'Buscar' }).click();
  await home.getByRole('button', { name: 'Agregar LECHE LALA ENTERA 1 LT' }).click();
  await home.getByRole('button', { name: /Ver mi pedido \(/ }).click();
  await expect(home.getByText('Ubicación agregada')).toBeVisible();
  await home.getByLabel('Calle').fill('Calle 9a');
  await expect(home.getByText('Ubicación agregada')).toHaveCount(0);
  // Esta vez pasa a recogerlo: sin dirección, sin envío y sin el pedido mínimo.
  await home.getByRole('button', { name: 'Menos' }).first().click();
  await expect(home.getByText('El pedido mínimo es de')).toBeVisible();
  await home.getByRole('radio', { name: 'Paso a recogerlo' }).check();
  await expect(home.getByLabel('Calle')).toHaveCount(0);
  await expect(home.getByLabel('Con cuánto pagas')).toHaveCount(0);
  await expect(home.getByText('El pedido mínimo es de')).toHaveCount(0);
  await shot(home, '13-cliente-recoger');
  await home.getByRole('button', { name: 'Enviar pedido a la tienda' }).click();
  await expect(home.getByRole('heading', { name: 'Recibimos tu pedido' })).toBeVisible();
  await store
    .getByRole('button', { name: /#2 María Pérez.*Recoge en tienda/ })
    .click({ timeout: 25_000 });
  const pickup = store.getByRole('dialog', { name: /Pedido #2/ });
  await expect(pickup.getByText('Recoge en tienda')).toBeVisible();
  await pickup.getByRole('button', { name: 'Aceptar y preparar' }).click();
  await pickup.getByRole('button', { name: 'Ya está listo' }).click();
  await expect(pickup.getByRole('heading', { name: 'Entregar y cobrar' })).toBeVisible();
  await expect(pickup.getByRole('img', { name: 'Código QR para el repartidor' })).toHaveCount(0);
  await expect(pickup.getByRole('button', { name: 'Ya va en camino' })).toHaveCount(0);
  await shot(store, '14-tienda-recoger');
  await expect(
    home.getByRole('heading', { name: 'Tu pedido está listo para recoger' }),
  ).toBeVisible({ timeout: 20_000 });
  await shot(home, '15-cliente-listo');
  await pickup.getByRole('button', { name: 'Se pagó con tarjeta' }).click();
  await expect(pickup).toHaveCount(0);
  await expect(home.getByRole('heading', { name: 'Pedido entregado' })).toBeVisible({
    timeout: 20_000,
  });
  await home.getByRole('button', { name: 'Volver a la tienda' }).click();
  // La página pública no guarda la sesión ni la aplicación del personal.
  await expect(home.locator('link[rel=manifest]')).toHaveCount(0);
  expect((await home.goto('/pedir/no-existe'))!.status()).toBe(200);
  await expect(home.getByText('Esta tienda no recibe pedidos en línea')).toBeVisible();
});
