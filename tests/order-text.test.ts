import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  excluder,
  findProducts,
  indexProducts,
  parseAsk,
  quantityFor,
  splitAsks,
} from '../apps/api/src/order-text.ts';

const catalog = indexProducts(
  (
    [
      ['LECHE LALA ENTERA 1 LT', 2900],
      ['LECHE CONDENSADA NESTLE 375 G', 3500],
      ['CHOCOLATE CON LECHE CARLOS V', 1200],
      ['TORTILLA DE MAIZ KG', 2600, true],
      ['TORTILLAS DE HARINA TIA ROSA 12 PZ', 3200],
      ['CREMA DENTAL COLGATE 100 ML', 4200],
      ['PASTA LA MODERNA SPAGHETTI 200G', 1100],
      ['JAMON VIRGINIA FUD KG', 16000, true],
      ['COCA COLA 2 LT', 4000],
      ['COCA COLA 600 ML', 2000],
      ['COCA COLA LIGHT 600 ML', 2000],
      ['PAPEL HIGIENICO PETALO 4 ROLLOS', 3900],
      ['HUEVO BLANCO KG', 4800, true],
      ['TECATE LATA 355 ML', 2200],
      ['VINAGRE BLANCO 1 LT', 1900],
      ['JABON ZOTE ROSA 400G', 2500],
      ['GALLETAS MARIAS GAMESA 170 G', 1800],
      ['BOLSA SIN PRECIO', 0],
    ] as [string, number, boolean?][]
  ).map(([description, price, bulk], i) => ({
    id: String(i),
    clave: `75${i}`,
    description,
    price,
    bulk: !!bulk,
    category: description.startsWith('TECATE') ? 'CERVEZA' : '',
    department: '',
    wholesale: [],
    // Entre productos que coinciden igual, primero el que más se vende.
    sold: description.startsWith('LECHE LALA') ? 40 : 0,
  })),
);
const asked = (text: string) =>
  splitAsks(text)
    .map(parseAsk)
    .filter((a) => !!a)
    .map((a) => [a.text, a.unit, a.amount]);
const best = (text: string) => findProducts(catalog, text)[0]?.description;

test('separa lo que el cliente escribe o dice, con cantidades', () => {
  const three = [
    ['leche', 'piece', 1000],
    ['tortillas', 'piece', 1000],
    ['pasta de dientes', 'piece', 1000],
  ];
  assert.deepEqual(asked('Una leche, unas tortillas y una pasta de dientes'), three);
  // Dictado: sin comas.
  assert.deepEqual(
    asked('hola quiero una leche unas tortillas y una pasta de dientes por favor'),
    three,
  );
  assert.deepEqual(asked('2 cocas de 2 litros\n3 papel de baño'), [
    ['cocas de 2 litros', 'piece', 2000],
    ['papel de bano', 'piece', 3000],
  ]);
  assert.deepEqual(asked('coca de litro y medio y dos jabones'), [
    ['coca de litro y medio', 'piece', 1000],
    ['jabones', 'piece', 2000],
  ]);
  assert.deepEqual(asked('medio kilo de jamón, kilo y medio de huevo, 1.5 kg de tortillas'), [
    ['jamon', 'kilo', 500],
    ['huevo', 'kilo', 1500],
    ['tortillas', 'kilo', 1500],
  ]);
  assert.deepEqual(asked('250 gramos de jamón y tres cuartos de queso y un cuarto de crema'), [
    ['jamon', 'kilo', 250],
    ['queso', 'kilo', 750],
    ['crema', 'kilo', 250],
  ]);
  assert.deepEqual(
    asked('$20 de jamón, 30 pesos de queso, dos paquetes de galletas, un litro de leche'),
    [
      ['jamon', 'money', 2000],
      ['queso', 'money', 3000],
      ['galletas', 'piece', 2000],
      ['leche litro', 'piece', 1000],
    ],
  );
  assert.deepEqual(asked('dos kilos y medio de tortillas media docena de huevos'), [
    ['tortillas', 'kilo', 2500],
    ['huevos', 'piece', 6000],
  ]);
  assert.deepEqual(asked('hola buenas tardes'), []);
  assert.deepEqual(asked(' , y , 3 '), []);
});

test('encuentra el producto aunque el catálogo lo escriba de otra forma', () => {
  assert.equal(best('leche'), 'LECHE LALA ENTERA 1 LT');
  assert.equal(best('leche litro'), 'LECHE LALA ENTERA 1 LT');
  assert.equal(best('tortillas de maiz'), 'TORTILLA DE MAIZ KG');
  assert.equal(best('pasta de dientes'), 'CREMA DENTAL COLGATE 100 ML');
  assert.equal(best('papel de baño'), 'PAPEL HIGIENICO PETALO 4 ROLLOS');
  assert.equal(best('cocas de 2 litros'), 'COCA COLA 2 LT');
  assert.equal(best('jamon'), 'JAMON VIRGINIA FUD KG');
  assert.equal(best('huevos'), 'HUEVO BLANCO KG');
  // Una letra mal escrita.
  assert.equal(best('galetas'), 'GALLETAS MARIAS GAMESA 170 G');
  assert.equal(best('753'), 'TORTILLA DE MAIZ KG');
  assert.equal(best('destornillador'), undefined);
  assert.equal(best('bolsa sin precio'), undefined);
});

test('cantidad según cómo se vende el producto', () => {
  const ham = { bulk: true, price: 16000 },
    piece = { bulk: false, price: 2900 };
  const ask = (text: string) => parseAsk(splitAsks(text)[0])!;
  assert.equal(quantityFor(ask('medio kilo de jamon'), ham), 500);
  assert.equal(quantityFor(ask('20 pesos de jamon'), ham), 125);
  assert.equal(quantityFor(ask('un jamon'), ham), 1000);
  assert.equal(quantityFor(ask('3 leches'), piece), 3000);
  assert.equal(quantityFor(ask('un kilo de leche'), piece), 1000);
});

test('palabras restringidas: por palabra completa, en descripción o categoría', () => {
  const out = excluder('cerveza, vino\ncoca cola light');
  assert.deepEqual(
    catalog.filter(out).map((p) => p.description),
    ['COCA COLA LIGHT 600 ML', 'TECATE LATA 355 ML'],
  );
  assert.equal(catalog.filter(excluder(' , \n')).length, 0);
});
