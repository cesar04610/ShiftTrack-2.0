import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
const password = 'ShiftTrack-demo-2026!';
const api = process.env.E2E_API_URL || 'http://127.0.0.1:8080';
// Requiere la API en modo de prueba (AIRTIME_PROVIDER sin definir fuera de producción, o «simulated»).
test('recargas y servicios: modo de prueba, recarga aprobada, rechazo, pago de CFE, corte y consulta del administrador', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8),
    username = `recargas-${suffix}`;
  const login = await page.request.post(`${api}/api/v1/auth/login`, {
    data: { username: 'cesar', password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };
  const created = await page.request.post(`${api}/api/v1/branches`, {
    headers,
    data: { name: `Recargas ${suffix}`, register_count: 2, supplier_register: 2 },
  });
  expect(created.ok()).toBeTruthy();
  const branch = await created.json();
  expect(
    (
      await page.request.post(`${api}/api/v1/users`, {
        headers,
        data: { username, name: 'Caja recargas', role: 'employee', branch_id: branch.id, password },
      })
    ).ok(),
  ).toBeTruthy();

  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByLabel('Selecciona tu caja', { exact: true }).selectOption('1');
  await page.getByRole('button', { name: 'Entrar a esta caja', exact: true }).click();
  await page.getByRole('button', { name: 'Recargas y servicios', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Modo de prueba' })).toBeVisible();

  // Recarga aprobada, con confirmación del número y cambio.
  await page.getByRole('radio', { name: 'Telcel', exact: true }).click();
  await page.getByLabel('Número a 10 dígitos').fill('614 123 4567');
  await page.getByLabel('Confírmalo').fill('6141234560');
  await page.getByRole('radio', { name: '$100.00', exact: true }).click();
  await page.getByLabel('Paga con', { exact: false }).fill('200');
  await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('no coinciden');
  await page.getByLabel('Confírmalo').fill('6141234567');
  await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Confirma con el cliente' });
  await expect(confirm).toContainText('614 123 4567');
  await expect(confirm).toContainText('cambio $100.00');
  await confirm.getByRole('button', { name: 'Confirmar y enviar' }).click();
  const approved = page.getByRole('dialog', { name: /Recarga aprobada · R-000001/ });
  await expect(approved).toBeVisible();
  await expect(approved).toContainText('$100.00');
  await approved.getByRole('button', { name: 'Terminar' }).click();

  // Rechazo del proveedor: se indica devolver el dinero.
  await page.getByRole('radio', { name: 'AT&T', exact: true }).click();
  await page.getByLabel('Número a 10 dígitos').fill('6140000000');
  await page.getByLabel('Confírmalo').fill('6140000000');
  await page.getByRole('radio', { name: '$50.00', exact: true }).click();
  await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar y enviar' }).click();
  const rejected = page.getByRole('dialog', { name: /Operación rechazada · R-000002/ });
  await expect(rejected).toContainText('Devuelve $50.00 al cliente');
  await rejected.getByRole('button', { name: 'Entendido' }).click();

  // Pago de CFE con consulta de adeudo y tarjeta.
  await page.getByRole('tab', { name: 'Pago de servicio' }).click();
  await page.getByRole('radio', { name: 'CFE (luz)', exact: true }).click();
  await page.getByLabel('Referencia del recibo', { exact: false }).fill('123456789012');
  await page.getByLabel('Confírmalo').fill('123456789012');
  await page.getByRole('button', { name: 'Consultar adeudo' }).click();
  await expect(page.getByText(/Adeudo: \$/)).toBeVisible();
  await page.getByRole('radio', { name: 'Tarjeta', exact: true }).click();
  await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar y enviar' }).click();
  const paid = page.getByRole('dialog', { name: /Pago aprobado · R-000003/ });
  await expect(paid).toBeVisible();
  await paid.getByRole('button', { name: 'Terminar' }).click();

  const rows = page.locator('table tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'R-000002' })).toContainText('Rechazada');

  // Mi corte suma solo lo aprobado: $100 en efectivo y el pago de CFE con tarjeta.
  await page.getByRole('button', { name: 'Mi corte', exact: true }).click();
  const card = page.locator('.card').filter({ hasText: 'Recargas y pagos de servicios' });
  await expect(card).toContainText('2 operaciones aprobadas');
  await expect(card.locator('.turn-sales > div').nth(1)).toContainText('$100.00');
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();

  // El dueño consulta el día en Productos.
  await page.getByLabel('Usuario', { exact: true }).fill('cesar');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await page.getByLabel('Sucursal', { exact: true }).selectOption(branch.id);
  await page.getByRole('button', { name: 'Productos', exact: true }).click();
  const admin = page.locator('.card').filter({ hasText: 'Recargas y pagos de servicios' });
  await expect(admin).toContainText('Modo de prueba');
  await expect(admin.getByRole('cell', { name: 'Caja recargas' })).toBeVisible();
  await admin.getByText(/R-000001/).click();
  await expect(admin.getByText(/Envío · aprobada/)).toBeVisible();
});
