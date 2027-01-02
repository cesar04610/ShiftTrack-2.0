import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { speechDetector } from '../apps/web/src/pedir/voice.js';
if (
  !process.env.MIGRATION_DATABASE_URL ||
  process.env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.MIGRATION_DATABASE_URL).hostname,
  )
)
  throw Error('Las pruebas requieren PostgreSQL local.');
process.env.NODE_ENV = 'test';

// Un servicio de IA de mentira: contesta lo que cada prueba le deja preparado.
type Step = (body: any) => object;
let steps: Step[] = [];
const asked: any[] = [];
const fake = createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const p of req) parts.push(p as Buffer);
  const body = JSON.parse(Buffer.concat(parts).toString());
  res.setHeader('Content-Type', 'application/json');
  a.equal(req.url, '/v1beta/interactions');
  a.equal(req.headers['x-goog-api-key'], 'clave-de-prueba');
  asked.push(body);
  if (body.model === 'gemini-transcribe-1')
    return res.end(
      JSON.stringify({ status: 'completed', steps: [output(' dos litros de leche ')] }),
    );
  const step = steps.shift();
  if (!step) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT' } }));
  }
  const answer = step(body) as { type: string };
  res.end(
    JSON.stringify({
      id: 'v1_1',
      status: answer.type === 'function_call' ? 'requires_action' : 'completed',
      steps: [{ type: 'thought', signature: 'firma' }, answer],
    }),
  );
});
const output = (text: string) => ({ type: 'model_output', content: [{ type: 'text', text }] });
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
process.env.GEMINI_API_KEY = 'clave-de-prueba';
process.env.GEMINI_BASE_URL = `http://127.0.0.1:${(fake.address() as any).port}`;
process.env.ASSISTANT_DAILY_LIMIT = '20';
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');
const { spend, quantityOf } = await import('../apps/api/src/assistant.js');

const say = (words: object): object => {
  const answer = { pays_with: null, pickup: null, ...words };
  return output(JSON.stringify(answer));
};
// La clave que el servidor le puso a un producto en lo último que le mandó al modelo.
const ref = (body: any, name: string) =>
  JSON.stringify(body.input).match(new RegExp(`(p\\d+) \\| ${name}`))![1];
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  slug = `voz-${branch.slice(0, 8)}`,
  ids: Record<string, string> = {};
let server: ReturnType<typeof app.listen>, base: string;
const post = async (path: string, body: unknown, type = 'application/json') => {
  const r = await fetch(`${base}/api/v1/public/${slug}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': type },
    body: type === 'application/json' ? JSON.stringify(body) : (body as any),
  });
  return { status: r.status, body: await r.json() };
};
const talk = (text: string, cart: object[] = [], seen: string[] = [], earlier: object[] = []) =>
  post('/assistant', { turns: [...earlier, { role: 'user', text }], cart, seen });

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,1)', [branch, 'Voz']);
  await db.query(
    `INSERT INTO delivery_settings(branch_id,enabled,slug,phone,colonies,min_order_cents,opens,closes,weekdays,card,excluded_words,privacy_notice)
     VALUES($1,true,$2,'6141234567','[{"name":"Centro","fee_cents":0}]',0,'00:00','23:59','{0,1,2,3,4,5,6}',false,'cerveza','Aviso')`,
    [branch, slug],
  );
  for (const [key, description, price, bulk] of [
    ['zaragoza', 'LECHE ZARAGOZA 1 LT', 2700, false],
    ['lala', 'LECHE LALA ENTERA 1 LT', 2900, false],
    ['alpura', 'LECHE ALPURA 1 LT', 3100, false],
    ['frijol', 'FRIJOL PINTO 1 KG', 4200, false],
    ['tortilla', 'TORTILLAS MAZORQUIN 1 PZ', 2500, false],
    ['jamon', 'JAMON FUD KG', 16000, true],
    ['beer', 'CERVEZA TECATE', 2200, false],
  ] as const) {
    ids[key] = randomUUID();
    await db.query(
      `INSERT INTO products(branch_id,id,clave,description,price_cents,bulk) VALUES($1,$2,$3,$4,$5,$6)`,
      [branch, ids[key], `v${key}`, description, price, bulk],
    );
  }
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  fake.close();
  fake.closeAllConnections();
  await db.end();
  await pool.end();
});

test('leche, frijol y tortillas: agrega todo y pregunta solo por la leche', async () => {
  const info = await (await fetch(`${base}/api/v1/public/${slug}`)).json();
  a.equal(info.assistant, true);
  steps = [
    (b) =>
      say({
        changes: [
          { ref: ref(b, 'LECHE ZARAGOZA'), quantity: 2, unit: 'pieza' },
          { ref: ref(b, 'FRIJOL'), quantity: 1, unit: 'pieza' },
          { ref: ref(b, 'TORTILLAS'), quantity: 1, unit: 'pieza' },
        ],
        reply: 'Te agregué dos leches Zaragoza, ¿está bien esa?',
        complete: false,
      }),
  ];
  const r = await talk('quiero 2 litros de leche, 1 kilo de frijol y unas tortillas');
  a.equal(r.status, 200, JSON.stringify(r.body));
  a.deepEqual(
    r.body.changes.map((c: any) => [c.offer.id, c.quantity_milli]),
    [
      [ids.zaragoza, 2000],
      [ids.frijol, 1000],
      [ids.tortilla, 1000],
    ],
  );
  a.equal(r.body.changes[0].offer.sold, undefined);
  a.ok(r.body.seen.includes(ids.lala));
  const sent = asked.at(-1);
  a.equal(sent.store, false);
  a.equal(sent.model, 'gemini-3.5-flash-lite');

  // «Mejor la Lala»: cambia una por otra, con lo que ya estaba en el pedido.
  steps = [
    (b) =>
      say({
        changes: [
          { ref: ref(b, 'LECHE ZARAGOZA'), quantity: 0, unit: 'pieza' },
          { ref: ref(b, 'LECHE LALA'), quantity: 2, unit: 'pieza' },
        ],
        reply: 'Listo, te la cambié por Lala.',
        complete: false,
      }),
  ];
  const second = await talk(
    'no, mejor la otra',
    [{ product_id: ids.zaragoza, quantity_milli: 2000 }],
    r.body.seen,
    [
      { role: 'user', text: 'leche' },
      { role: 'assistant', text: r.body.reply },
    ],
  );
  a.deepEqual(
    second.body.changes.map((c: any) => [c.offer.id, c.quantity_milli]),
    [
      [ids.zaragoza, 0],
      [ids.lala, 2000],
    ],
  );
});

test('busca con otra palabra y corrige lo que no se puede antes de contestar', async () => {
  steps = [
    () => ({
      type: 'function_call',
      id: 'fc_1',
      name: 'buscar_productos',
      arguments: { searches: ['jamon', 'cerveza'] },
    }),
    (b) => {
      const found = b.input.at(-1);
      a.deepEqual([found.type, found.call_id], ['function_result', 'fc_1']);
      // El razonamiento regresa con su firma, como lo pide Google.
      a.deepEqual(b.input.at(-3), { type: 'thought', signature: 'firma' });
      // Lo restringido no existe para el asistente.
      a.match(found.result[0].text, /«cerveza»:\nsin resultados/);
      return say({
        changes: [
          { ref: ref(b, 'JAMON'), quantity: 1, unit: 'pieza' },
          { ref: 'p99', quantity: 1, unit: 'pieza' },
        ],
        reply: 'Ya lo agregué.',
        complete: false,
      });
    },
    (b) => {
      a.match(b.input.at(-1).content[0].text, /se vende por kilo.*p99: esa clave no existe/);
      return say({
        changes: [{ ref: ref(b, 'JAMON'), quantity: 20, unit: 'pesos' }],
        reply: 'Te agregué veinte pesos de jamón.',
        complete: false,
      });
    },
  ];
  const r = await talk('20 pesos de fiambre');
  a.equal(r.status, 200, JSON.stringify(r.body));
  a.deepEqual(
    r.body.changes.map((c: any) => c.quantity_milli),
    [125],
  );
});

test('conoce los datos de la tienda que ya están en su configuración', async () => {
  const facts = async () => {
    steps = [() => say({ changes: [], reply: 'Sí, al recibir tu pedido.', complete: false })];
    const r = await talk('¿puedo pagar en efectivo?');
    a.deepEqual([r.status, r.body.changes], [200, []]);
    return asked.at(-1).input.at(-1).content[0].text.split('</tienda>')[0];
  };
  const set = (values: string) =>
    db.query(`UPDATE delivery_settings SET ${values} WHERE branch_id=$1`, [branch]);
  const first = await facts();
  a.match(first, /Formas de pago a domicilio: efectivo, al recibir.*transferencia/);
  a.match(first, /de 00:00 a 23:59, todos los días/);
  a.match(first, /Centro .gratis./);
  a.match(first, /Pedido mínimo: no hay/);
  a.match(first, /Tiempo de entrega: aproximadamente 20 minutos.*llamar a la tienda al 6141234567/);
  a.match(first, /no se da factura/);
  a.match(first, /ya enviado: tiene que llamar a la tienda/);
  a.doesNotMatch(first, /Comisión/);
  a.doesNotMatch(first, /Pago en línea|Clip|no lo ha pagado/);
  a.match(first, /Cerveza y cigarros: no se venden en línea/);
  await set(
    `card=true,paused=true,min_order_cents=10000,weekdays='{1,6}',colonies='[{"name":"Norte","fee_cents":2500}]'`,
  );
  const changed = await facts();
  await set(
    `card=false,paused=false,min_order_cents=0,weekdays='{0,1,2,3,4,5,6}',colonies='[{"name":"Centro","fee_cents":0}]'`,
  );
  a.match(changed, /efectivo o tarjeta/);
  a.match(changed, /Comisión por pagar con tarjeta: no se cobra/);
  a.match(changed, /lunes, sábado. En este momento los pedidos están en pausa/);
  a.ok(changed.includes('Norte ($25.00)'));
  a.ok(changed.includes('$100.00 en productos'));
  // El pago en línea se ofrece solo si está activado y el servidor tiene la cuenta de Clip.
  await set('online=true');
  a.doesNotMatch(await facts(), /Clip/);
  process.env.CLIP_API_KEY = process.env.CLIP_API_SECRET = 'prueba';
  const online = await facts();
  delete process.env.CLIP_API_KEY;
  delete process.env.CLIP_API_SECRET;
  await set('online=false');
  a.match(online, /Pago en línea: sí, con tarjeta y sin comisión/);
  a.match(online, /ya pagó en línea se cancela solo llamando a la tienda/);
  a.match(online, /Si no pasa ese día y no lo ha pagado/);
  a.match(asked.at(-1).system_instruction, /Nunca pidas ni aceptes .* tarjeta/);
});

test('anota el billete con que van a pagar y descarta lo que no puede ser', async () => {
  for (const [said, kept] of [
    [1000, 1000],
    [0, 0],
    [null, null],
    [-5, null],
    [99_999, null],
  ]) {
    steps = [() => say({ changes: [], reply: 'Anotado.', complete: false, pays_with: said })];
    a.equal((await talk('voy a pagar con un billete')).body.pays_with, kept);
  }
});

test('marca si el cliente pasa por su pedido', async () => {
  for (const pickup of [true, false, null]) {
    steps = [() => say({ changes: [], reply: 'Listo.', complete: false, pickup })];
    a.equal((await talk('yo paso por él')).body.pickup, pickup);
  }
});

test('cantidades: por pieza, por kilo, por dinero y sin pasar de lo que hay', () => {
  const offer = {
    id: 'x',
    description: 'X',
    price: 16000,
    bulk: false,
    wholesale: [],
    available: 'yes' as const,
    max_milli: 3000,
    photo: null,
  };
  a.equal(quantityOf(offer, 2, 'pieza'), 2000);
  a.equal(quantityOf(offer, 0, 'pieza'), 0);
  a.equal(typeof quantityOf(offer, 1.5, 'pieza'), 'string');
  a.equal(quantityOf(offer, 4, 'pieza'), 'solo se pueden pedir 3 piezas');
  a.equal(typeof quantityOf(offer, -1, 'pieza'), 'string');
  a.equal(quantityOf({ ...offer, bulk: true }, 0.5, 'kilo'), 500);
  a.equal(quantityOf({ ...offer, available: 'no' }, 1, 'pieza'), 'está agotado');
});

test('la grabación se vuelve texto y solo acepta audio', async () => {
  const r = await post('/assistant/voice', new Blob([new Uint8Array(500)]), 'audio/webm');
  a.deepEqual([r.status, r.body.text], [200, 'dos litros de leche']);
  a.deepEqual(asked.at(-1).input[0], {
    type: 'audio',
    data: Buffer.alloc(500).toString('base64'),
    mime_type: 'audio/webm',
  });
  a.equal(asked.at(-1).store, false);
  // Así graba un iPhone.
  await post('/assistant/voice', new Blob([new Uint8Array(500)]), 'audio/mp4');
  a.equal(asked.at(-1).input[0].mime_type, 'audio/m4a');
  a.equal((await post('/assistant/voice', { x: 1 })).status, 400);
});

test('si la IA falla o se llega al límite del día, la búsqueda de siempre sigue', async () => {
  steps = [];
  const failed = await talk('leche');
  a.deepEqual([failed.status, failed.body.code], [503, 'ASSISTANT_UNAVAILABLE']);
  const day = new Date('2026-12-26T12:00:00Z'),
    other = randomUUID();
  for (let i = 0; i < 20; i++) spend(other, 'reply', day);
  a.throws(() => spend(other, 'reply', day), /asistente/);
  spend(other, 'voice', day);
  spend(other, 'reply', new Date('2026-12-27T12:00:00Z'));
  a.equal((await post('/interpret', { text: 'leche' })).body.asks[0].options.length, 3);
});

test('escucha hasta que la persona termina, no hasta la primera pausa', () => {
  const run = (moments: [level: number, ms: number][]) => {
    const detect = speechDetector();
    let at = 0;
    for (const [level, ms] of moments)
      for (let t = 0; t < ms; t += 50) {
        at += 50;
        const state = detect(level, 50);
        if (state === 'done' || state === 'nobody') return [state, at];
      }
    return ['sigue', at];
  };
  // «Una leche… y tortillas», con un segundo para pensar en medio.
  const [state, at] = run([
    [0.004, 800],
    [0.12, 1200],
    [0.004, 1000],
    [0.12, 1000],
    [0.004, 3000],
  ]);
  a.equal(state, 'done');
  a.ok((at as number) >= 5300 && (at as number) <= 5500, String(at));
  a.deepEqual(run([[0.004, 15000]]), ['nobody', 10000]);
  // Un portazo no es una voz.
  a.equal(
    run([
      [0.004, 500],
      [0.3, 100],
      [0.004, 12000],
    ])[0],
    'nobody',
  );
  // Con ruido de calle parejo también nota el final.
  a.equal(
    run([
      [0.03, 1500],
      [0.2, 1500],
      [0.03, 3000],
    ])[0],
    'done',
  );
});
