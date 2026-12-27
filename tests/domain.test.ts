import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  parseMoney,
  cutAmounts,
  cutWarnings,
  shiftLabel,
  shiftBusinessDate,
  canonical,
} from '../packages/domain/index.js';
test('centavos exactos y diferencias sin coma flotante', () => {
  assert.equal(parseMoney('123.09'), '12309');
  assert.equal(parseMoney('9000000000.01'), '900000000001');
  assert.deepEqual(cutAmounts('100000', '20000', '79000'), {
    expected: '80000',
    difference: '-1000',
  });
  assert.throws(() => parseMoney('1.001'));
  assert.throws(() => cutAmounts('100', '200', '0'));
});
test('turno y fecha según entrada, con tarde desde las 15:00', () => {
  const tz = 'America/Mazatlan';
  assert.equal(shiftLabel('2026-10-03T11:59:59Z', tz), 'Tarde');
  assert.equal(shiftLabel('2026-10-03T12:00:00Z', tz), 'Mañana');
  assert.equal(shiftLabel('2026-10-03T21:59:59Z', tz), 'Mañana');
  assert.equal(shiftLabel('2026-10-03T22:00:00Z', tz), 'Tarde');
  assert.equal(shiftBusinessDate('2026-10-04T11:30:00Z', tz), '2026-10-03');
  assert.equal(shiftBusinessDate('2026-10-04T12:00:00Z', tz), '2026-10-04');
});
test('serialización canónica estable entre navegador y servidor', () => {
  assert.equal(
    canonical({ z: [{ b: 2, a: 1 }], a: 'á' }),
    canonical({ a: 'á', z: [{ a: 1, b: 2 }] }),
  );
});
test('un corte normal se guarda sin preguntar y uno raro explica por qué', () => {
  const cut = (sales: string, card: string, declared: string) => ({
    sales_cents: sales,
    card_cents: card,
    declared_cents: declared,
  });
  assert.deepEqual(cutWarnings(cut('1660000', '500000', '1159000')), []);
  assert.deepEqual(cutWarnings(cut('2500000', '0', '2500000')), []);
  assert.deepEqual(cutWarnings(cut('500000', '100000', '370001')), []);
  assert.match(cutWarnings(cut('2500001', '0', '2500001'))[0], /más de lo normal/);
  // A missing decimal point is both too much money and a large shortage.
  assert.equal(cutWarnings(cut('45879200', '86000', '367000')).length, 2);
  assert.match(
    cutWarnings(cut('500000', '100000', '370000'))[0],
    /^Faltan \$300\.00 .*\$4,000\.00/,
  );
  assert.match(cutWarnings(cut('500000', '100000', '500000'))[0], /^Sobran \$1,000\.00/);
  const previous = cut('480000', '100000', '380000');
  assert.match(cutWarnings(cut('481000', '100000', '380000'), previous)[0], /corte anterior/);
  assert.deepEqual(cutWarnings(cut('380000', '0', '380000'), cut('380000', '0', '380000')), []);
  assert.throws(() => cutWarnings(cut('100', '200', '0')));
});
