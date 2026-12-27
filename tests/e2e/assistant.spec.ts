import { test, expect, devices } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Un micrófono de mentira que «habla» dos veces con una pausa corta y luego calla, para probar
// la grabación de verdad. Las respuestas del servidor se simulan; las suyas están en
// tests/assistant.test.ts.
const rate = 16000,
  sound = [1.0, 0.8, 1.0, 3.2].flatMap((seconds, i) =>
    Array.from({ length: seconds * rate }, (_, t) =>
      i % 2 ? 0 : Math.round(9000 * Math.sin((t * 2 * Math.PI * 300) / rate)),
    ),
  ),
  wav = Buffer.alloc(44 + sound.length * 2);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + sound.length * 2, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24);
wav.writeUInt32LE(rate * 2, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(sound.length * 2, 40);
sound.forEach((v, i) => wav.writeInt16LE(v, 44 + i * 2));
const file = join(tmpdir(), 'mostrador-voz.wav');
writeFileSync(file, wav);
const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
test.use({
  ...phone,
  permissions: ['microphone'],
  launchOptions: {
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${file}`,
    ],
  },
});
const offer = (id: number, description: string, price: number) => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  description,
  price,
  bulk: false,
  wholesale: [],
  available: 'yes',
  max_milli: 9000,
});
const zaragoza = offer(1, 'LECHE ZARAGOZA 1 LT', 2700),
  beans = offer(2, 'FRIJOL PINTO 1 KG', 4200),
  tortillas = offer(3, 'TORTILLAS MAZORQUIN', 2500);

test('asistente: platica por voz, llena el pedido y, si falla, queda la búsqueda', async ({
  page,
}) => {
  const words = [
      'Quiero dos litros de leche, un kilo de frijol y unas tortillas',
      'Sí, esa está bien, es todo',
    ],
    sizes: number[] = [],
    bodies: any[] = [];
  let down = false;
  await page.addInitScript(() => {
    // Sin voces instaladas el navegador de pruebas nunca avisa que terminó de hablar.
    (window as any).said = [];
    speechSynthesis.speak = (u) => {
      (window as any).said.push(u.text);
      setTimeout(() => u.onend?.(new Event('end') as any), 100);
    };
  });
  await page.route('**/api/v1/public/voz**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/voz'))
      return route.fulfill({
        json: {
          enabled: true,
          name: 'Madeira',
          phone: '6141234567',
          open: true,
          paused: false,
          opens: '08:00',
          closes: '22:00',
          weekdays: [0, 1, 2, 3, 4, 5, 6],
          colonies: [{ name: 'Centro', fee_cents: 0 }],
          min_order_cents: 0,
          card: false,
          privacy_notice: 'Aviso',
          assistant: true,
        },
      });
    if (url.endsWith('/assistant/voice')) {
      sizes.push(route.request().postDataBuffer()!.length);
      return route.fulfill({ json: { text: words[sizes.length - 1] ?? '' } });
    }
    if (url.endsWith('/interpret'))
      return route.fulfill({ json: { asks: [{ text: 'queso', options: [] }] } });
    if (url.endsWith('/quote'))
      return route.fulfill({ json: { products: [zaragoza, beans, tortillas] } });
    if (down)
      return route.fulfill({ status: 503, json: { code: 'ASSISTANT_UNAVAILABLE', message: 'No' } });
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      json:
        bodies.length === 1
          ? {
              reply: 'Te agregué frijol, tortillas y dos leches Zaragoza. ¿Está bien esa leche?',
              complete: false,
              seen: [zaragoza.id],
              changes: [
                { offer: zaragoza, quantity_milli: 2000 },
                { offer: beans, quantity_milli: 1000 },
                { offer: tortillas, quantity_milli: 1000 },
              ],
            }
          : {
              reply:
                'Listo: dos leches Zaragoza, un kilo de frijol y unas tortillas. Toca Ver mi pedido.',
              complete: true,
              pays_with: 1000,
              pickup: true,
              seen: [],
              changes: [],
            },
    });
  });
  await page.goto('/pedir/voz');
  await page.getByRole('button', { name: 'Hablar' }).click();
  await expect(page.getByRole('button', { name: 'Te escucho' })).toBeVisible();
  // Una sola vez se toca el botón: contesta, vuelve a escuchar y termina solo.
  const order = page.getByRole('region', { name: 'Tu pedido' });
  await expect(order.getByText('LECHE ZARAGOZA 1 LT')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Sí, esa está bien, es todo')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Seguir hablando' })).toBeVisible();
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/asistente.png`, fullPage: true });
  // La pausa corta no partió la frase: dos grabaciones con audio para dos turnos.
  expect(sizes).toHaveLength(2);
  expect(Math.min(...sizes)).toBeGreaterThan(2000);
  expect(bodies[1].cart).toHaveLength(3);
  expect(bodies[1].seen).toEqual([zaragoza.id]);
  expect(bodies[1].turns.map((t: any) => t.role)).toEqual(['user', 'assistant', 'user']);
  expect(await page.evaluate(() => (window as any).said.filter(Boolean).length)).toBe(2);
  await expect(page.getByRole('button', { name: /Ver mi pedido \(3 productos\)/ })).toBeVisible();

  // El billete que dijo ya está en la casilla del cambio, y se puede corregir.
  await page.getByRole('button', { name: /Ver mi pedido/ }).click();
  await expect(page.getByRole('radio', { name: 'Paso a recogerlo' })).toBeChecked();
  await page.getByRole('radio', { name: 'A domicilio' }).check();
  const cash = page.getByLabel(/Con cuánto pagas/);
  await expect(cash).toHaveValue('1000');
  await cash.fill('500');
  await page.getByRole('button', { name: 'Seguir comprando' }).click();
  await page.getByRole('button', { name: /Ver mi pedido/ }).click();
  await expect(cash).toHaveValue('500');
  await page.getByRole('button', { name: 'Seguir comprando' }).click();

  down = true;
  await page.getByLabel('Escribe tu pedido').fill('queso');
  await page.getByRole('button', { name: 'Enviar mensaje' }).click();
  await expect(page.getByText('El asistente no está disponible por ahora')).toBeVisible();
  await expect(page.getByLabel('¿Qué necesitas?')).toHaveValue('queso');
  await expect(page.getByRole('button', { name: /Ver mi pedido \(3 productos\)/ })).toBeVisible();

  // Cancelar pregunta antes, quita todo y empieza otra plática, también desde los datos de entrega.
  await page.getByRole('button', { name: 'Cancelar pedido' }).click();
  await page.getByRole('button', { name: 'No', exact: true }).click();
  await page.getByRole('button', { name: /Ver mi pedido/ }).click();
  await page.getByRole('button', { name: 'Cancelar pedido' }).click();
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/cancelar.png`, fullPage: true });
  await page.getByRole('button', { name: 'Sí, cancelar' }).click();
  await expect(page.getByRole('button', { name: 'Hablar', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Ver mi pedido/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancelar pedido' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Hablar', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Ver mi pedido/ })).toHaveCount(0);
});
