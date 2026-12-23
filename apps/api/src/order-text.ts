// Turns what a customer writes or says («una leche, unas tortillas y medio kilo de jamón») into
// products of the catalog. It only proposes: the customer always sees and confirms the products.

export type SearchProduct = {
  id: string;
  clave: string;
  description: string;
  category: string;
  department: string;
  price: number;
  bulk: boolean;
  wholesale: [number, number][];
  // Times sold lately; among products that match equally, the usual one goes first.
  sold: number;
};
// What was asked for: pieces (thousandths), kilos (thousandths) or an amount of money (cents).
export type Ask = {
  text: string;
  words: string[];
  unit: 'piece' | 'kilo' | 'money';
  amount: number;
  // Whether the person said how much, or one was assumed.
  explicit: boolean;
};

export const fold = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const numbers: Record<string, number> = {
  un: 1,
  una: 1,
  uno: 1,
  unos: 1,
  unas: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  quince: 15,
  veinte: 20,
  treinta: 30,
  cincuenta: 50,
  cien: 100,
  medio: 0.5,
  media: 0.5,
};
const kilos = /^(kilos?|kilogramos?|kgs?|k)$/,
  grams = /^(gramos?|grs?|g)$/,
  // They say how it comes, not what it is: «dos paquetes de galletas» are two pieces.
  packages =
    /^(piezas?|pzas?|pz|paquetes?|paq|bolsas?|bolsitas?|latas?|botellas?|botes?|cajas?|cajitas?|frascos?|sobres?|barras?|rollos?|cartones|carton)$/,
  sizes = /^(litros?|lts?|l|mililitros?|ml|onzas?|oz|metros?|hojas|rollos|piezas|tabletas)$/,
  // Fillers of someone talking.
  filler = new Set(
    'hola oye buenas buenos dias tardes noches quiero quisiera necesito ocupo dame deme damelo ponme pongame mandame mandeme me mandas mandan traeme traiganme traigame porfa porfavor favor por tambien ademas gracias pues este eh mas otra otro encargar encargo pedir pedirte pedido agrega agregame anotame seria serian'.split(
      ' ',
    ),
  ),
  stop = new Set(
    'de del la las el los con para en a al y o que sea como lo le se tipo marca'.split(' '),
  );
// How people ask for things, and how they are usually named in the catalog.
const synonyms: [RegExp, string[]][] = [
  [
    /^pastas? (de |para )?(los )?dientes?$|^pasta dental$|^dentifrico$/,
    ['pasta dental', 'crema dental', 'colgate', 'crest'],
  ],
  [
    /^papel (de |del |para )?(bano|higienico|sanitario)$/,
    ['papel higienico', 'higienico', 'papel bano'],
  ],
  [
    /^jabon (de |para )?(los )?trastes?$|^lava ?trastes?$/,
    ['lavatrastes', 'jabon trastes', 'salvo', 'axion'],
  ],
  [
    /^jabon (de |para )?(la )?(ropa|lavar)$|^detergente$/,
    ['detergente', 'jabon polvo', 'ariel', 'roma', 'foca'],
  ],
  [/^suavizante( de ropa)?$/, ['suavizante', 'suavitel', 'downy']],
  [/^(cloro|blanqueador)$/, ['cloro', 'cloralex', 'blanqueador']],
  [/^(pan (de )?(caja|molde)|pan blanco)$/, ['pan blanco', 'pan caja', 'bimbo blanco']],
  [/^(refrescos?|sodas?)$/, ['refresco', 'coca cola', 'pepsi']],
  [/^cocas?$/, ['coca cola', 'coca']],
  [/^blanquillos?$/, ['huevo']],
  [
    /^toallas? (femeninas?|sanitarias?)$/,
    ['toallas femeninas', 'toalla', 'kotex', 'saba', 'always'],
  ],
  [/^panales?$/, ['panal', 'huggies', 'pampers']],
  [/^(papitas?|papas fritas|sabritas)$/, ['sabritas', 'papas']],
  [/^(manteca|aceite)( de| para)? cocinar$/, ['aceite']],
  [
    /^croquetas?( de| para)?( el)? (perro|gato)$/,
    ['croquetas', 'alimento perro', 'dog chow', 'pedigree', 'whiskas'],
  ],
];

// «Tortillas» finds «TORTILLA»: plurals are compared without their ending.
export function stem(word: string) {
  if (word.length > 4 && /[^aeiou]es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}
const wordsOf = (value: string) =>
  fold(value)
    .split(/[^a-z0-9.]+/)
    .filter(Boolean);

// Where each thing asked for starts.
export function splitAsks(text: string): string[] {
  const clean = fold(text)
    // 1,500 and 1.5 keep their number; any other comma or period separates.
    .replace(/(\d),(\d{3})\b/g, '$1$2')
    .replace(/(\d)[.,](\d)/g, '$1·$2')
    .replace(/[\n;,.!?¿¡+•*]+/g, ' , ')
    .replace(/·/g, '.')
    .replace(/\$\s*(\d+(?:\.\d+)?)(\s*pesos)?/g, ' $1 pesos ')
    .replace(/(\d)(kilos?|kgs?|k|gramos?|grs?|g|litros?|lts?|l|ml|oz)\b/g, '$1 $2');
  const words = clean.split(/\s+/).filter(Boolean);
  const parts: string[][] = [[]];
  const amount = (w?: string) => !!w && (w in numbers || /^\d+(\.\d+)?$/.test(w));
  for (let i = 0; i < words.length; i++) {
    const w = words[i],
      now = parts[parts.length - 1],
      next = words[i + 1];
    // Something was already named here, so another amount or «y» starts the next product.
    const named = now.some(
      (x) =>
        !amount(x) &&
        !stop.has(x) &&
        !filler.has(x) &&
        !kilos.test(x) &&
        !grams.test(x) &&
        !packages.test(x) &&
        !/^(docenas?|pesos|cuartos?)$/.test(x),
    );
    if (w === ',') {
      if (now.length) parts.push([]);
    } else if (/^(y|e|mas|tambien|ademas)$/.test(w)) {
      // «kilo y medio», «litro y medio», «uno y cuarto».
      if (/^(medio|media|cuarto)$/.test(next || '') && !named) now.push(w);
      else if (/^(medio|media|cuarto)$/.test(next || '') && sizes.test(now.at(-1) || '')) {
        now.push('y', next!);
        i++;
      } else if (now.length) parts.push([]);
    } else if (
      amount(w) &&
      named &&
      // «coca de 2 litros», «leche 1 litro», «galletas de 30 piezas» describe the same product.
      !/^(de|con|x|numero|num)$/.test(now.at(-1) || '') &&
      !sizes.test(next || '') &&
      !(grams.test(next || '') && words[i + 2] !== 'de')
    )
      parts.push([w]);
    else now.push(w);
  }
  return parts.map((p) => p.join(' ')).filter((p) => p.trim());
}

export function parseAsk(part: string): Ask | null {
  let words = part.split(/\s+/).filter((w) => w && !filler.has(w));
  let amount = 1,
    explicit = false,
    unit: Ask['unit'] = 'piece';
  const value = (w?: string) =>
    w === undefined
      ? undefined
      : w in numbers
        ? numbers[w]
        : /^\d{1,4}(\.\d{1,3})?$/.test(w)
          ? Number(w)
          : undefined;
  while (words.length && stop.has(words[0])) words.shift();
  const first = value(words[0]);
  // «cuarto de jamón», «tres cuartos de queso», «kilo y medio de carne».
  if (/^cuartos?$/.test(words[0] || '') || /^cuartos?$/.test(words[1] || '')) {
    const quarters = words[0].startsWith('cuarto') ? 1 : (first ?? 1);
    words = words.slice(words[0].startsWith('cuarto') ? 1 : 2);
    if (words[0] === 'de' && kilos.test(words[1] || '')) words = words.slice(2);
    [amount, unit, explicit] = [quarters * 0.25, 'kilo', true];
  } else {
    if (first !== undefined) {
      amount = first;
      explicit = !/^un[ao]s$/.test(words[0]);
      words = words.slice(1);
    }
    const what = words[0] || '',
      more = () => {
        if (words[0] === 'y' && /^(medio|media|cuarto)$/.test(words[1] || '')) {
          const extra = words[1] === 'cuarto' ? 0.25 : 0.5;
          words = words.slice(2);
          return extra;
        }
        return 0;
      };
    if (first !== undefined) amount += more();
    if (kilos.test(what) && words.length > 1) {
      words = words.slice(1);
      amount += more();
      [unit, explicit] = ['kilo', true];
    } else if (grams.test(what) && words.length > 1) {
      words = words.slice(1);
      [amount, unit, explicit] = [amount / 1000, 'kilo', true];
    } else if (what === 'pesos' && words.length > 1) {
      words = words.slice(1);
      [unit, explicit] = ['money', true];
    } else if (/^docenas?$/.test(what) && words.length > 1) {
      words = words.slice(1);
      [amount, explicit] = [amount * 12, true];
    } else if (packages.test(what) && words.length > 1) {
      words = words.slice(1);
      amount += more();
    } else if (/^litros?$/.test(what) && words[1] === 'de') words = [...words.slice(2), 'litro'];
  }
  while (words.length && stop.has(words[0])) words.shift();
  if (!words.some((w) => /[a-z]{2}/.test(w))) return null;
  // Half a bottle does not exist.
  if (unit === 'piece') amount = Math.max(1, Math.round(amount));
  return {
    text: words.join(' '),
    words,
    unit,
    amount: Math.round(amount * (unit === 'money' ? 100 : 1000)),
    explicit,
  };
}

const LITER = new Set(['litro', 'lt', 'l', '1l', '1lt', '1litro', 'lts']);
function near(x: string, y: string) {
  // One letter wrong, missing or extra.
  if (Math.abs(x.length - y.length) > 1) return false;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  const [a, b] = [x.slice(i), y.slice(i)];
  return a.slice(1) === b.slice(1) || a === b.slice(1) || a.slice(1) === b;
}

export type Indexed = SearchProduct & { stems: string[]; groups: string[] };
export const indexProducts = (products: SearchProduct[]): Indexed[] =>
  products.map((p) => ({
    ...p,
    stems: wordsOf(p.description).map(stem),
    groups: wordsOf(`${p.category} ${p.department}`).map(stem),
  }));

function score(p: Indexed, query: string[]) {
  let points = 0,
    matched = 0;
  query.forEach((q, at) => {
    let best = 0;
    p.stems.forEach((w, position) => {
      const hit =
        w === q
          ? 4
          : q.length >= 3 && w.startsWith(q)
            ? 2.5
            : w.length >= 4 && q.startsWith(w)
              ? 2
              : q.length >= 5 && near(q, w)
                ? 1.5
                : LITER.has(q) && LITER.has(w)
                  ? 3
                  : 0;
      // What a product is goes at the start of its description.
      if (hit) best = Math.max(best, hit + (at === 0 && position === 0 ? 3 : 0));
    });
    if (!best && p.groups.includes(q)) best = 1.5;
    if (best) matched++;
    points += best;
  });
  return { points: points - p.stems.length * 0.1, matched };
}

// The best products for some words, best first.
export function findProducts(products: Indexed[], text: string, limit = 12) {
  const plain = fold(text).trim().replace(/\s+/g, ' ');
  const code = products.find((p) => p.clave.toLowerCase() === plain);
  if (code) return [code];
  const phrases = [plain, ...(synonyms.find(([is]) => is.test(plain))?.[1] ?? [])];
  const found = new Map<string, { p: Indexed; points: number }>();
  phrases.forEach((phrase, i) => {
    const query = wordsOf(phrase)
      .filter((w) => !stop.has(w))
      .map(stem);
    if (!query.length) return;
    const hits = products
      .map((p) => ({ p, ...score(p, query) }))
      .filter((h) => h.matched && h.p.price > 0);
    const most = Math.max(0, ...hits.map((h) => h.matched));
    // A synonym must match whole; what the person said, at least half of it.
    if (i ? most < query.length : most * 2 < query.length) return;
    for (const h of hits) {
      if (h.matched < most) continue;
      // Matching everything that was said is worth more than any synonym.
      const points =
        h.points / query.length +
        (i ? 0 : most === query.length ? 6 : 0) +
        Math.log10(1 + h.p.sold);
      if ((found.get(h.p.id)?.points ?? -1) < points) found.set(h.p.id, { p: h.p, points });
    }
  });
  return [...found.values()]
    .sort((x, y) => y.points - x.points || x.p.description.localeCompare(y.p.description, 'es'))
    .slice(0, limit)
    .map((h) => h.p);
}

// How much of a product answers what was asked, in thousandths.
export function quantityFor(ask: Ask, p: { bulk: boolean; price: number }) {
  if (!p.bulk) return ask.unit === 'piece' ? ask.amount : 1000;
  if (ask.unit === 'kilo') return ask.amount;
  // «20 pesos de jamón», rounded to 5 grams.
  if (ask.unit === 'money') return Math.max(5, Math.round((ask.amount * 1000) / p.price / 5) * 5);
  // «tres aguacates» sold by weight: nobody knows how much they weigh; a kilo to start from.
  return 1000;
}

// Words that keep a product out of the online store, one by one or in phrases («pall mall»).
export function excluder(list: string) {
  const phrases = list
    .split(/[\n,;]+/)
    .map((p) => wordsOf(p).map(stem))
    .filter((p) => p.length);
  return (p: Indexed) =>
    phrases.some((phrase) =>
      [p.stems, p.groups].some((words) =>
        words.some((_, i) => phrase.every((w, j) => words[i + j] === w)),
      ),
    );
}
export const DEFAULT_EXCLUDED =
  'cerveza, caguama, vino, tequila, mezcal, whisky, vodka, ron, brandy, licor, coñac, ginebra, sotol, tecate, heineken, carta blanca, indio, cigarro, cigarrillo, tabaco, vape, marlboro, pall mall, camel, delicados, encendedor, medicamento, medicina, farmacia, pastilla, aspirina, paracetamol, ibuprofeno, antigripal';
