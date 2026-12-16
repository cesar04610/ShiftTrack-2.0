import type { AirtimeProduct, AirtimeProvider, ProviderOutcome, SendRequest } from './provider.js';

// Proveedor simulado (modo de prueba): responde como un proveedor real, sin mover dinero.
// Los últimos cuatro dígitos del número o la referencia provocan cada caso que hay que saber
// atender en caja:
//   …0000  rechazada por el proveedor (número o referencia no válidos)
//   …1111  sin respuesta al enviar; al consultar, resulta aprobada
//   …2222  sin respuesta al enviar; al consultar, el proveedor no la tiene y se reenvía
//   …3333  el proveedor no está disponible en el primer intento; el reintento se aprueba
//   …4444  sin respuesta y el proveedor tampoco contesta la consulta: queda en verificación
// Cualquier otro número se aprueba.
export const SIMULATED_CASES = {
  '0000': 'Rechazada por el proveedor',
  '1111': 'Sin respuesta al enviar; la consulta la confirma',
  '2222': 'Sin respuesta; el proveedor no la tiene y se reenvía',
  '3333': 'Proveedor no disponible; el reintento se aprueba',
  '4444': 'Queda en verificación',
} as const;

const pesos = (list: number[]) => list.map((p) => p * 100);
const phone = { account_label: 'Número a 10 dígitos', account_pattern: '\\d{10}' };
const products: AirtimeProduct[] = [
  {
    code: 'TELCEL',
    kind: 'topup',
    name: 'Telcel',
    amounts: pesos([10, 20, 30, 50, 80, 100, 150, 200, 300, 500]),
    ...phone,
  },
  {
    code: 'ATT',
    kind: 'topup',
    name: 'AT&T',
    amounts: pesos([10, 20, 30, 50, 100, 150, 200, 300, 500]),
    ...phone,
  },
  {
    code: 'MOVISTAR',
    kind: 'topup',
    name: 'Movistar',
    amounts: pesos([10, 20, 30, 50, 60, 100, 120, 150, 200, 300, 500]),
    ...phone,
  },
  {
    code: 'BAIT',
    kind: 'topup',
    name: 'Bait',
    amounts: pesos([30, 50, 100, 125, 150, 200, 230]),
    ...phone,
  },
  {
    code: 'UNEFON',
    kind: 'topup',
    name: 'Unefon',
    amounts: pesos([10, 20, 30, 50, 100, 150, 200, 300]),
    ...phone,
  },
  {
    code: 'VIRGIN',
    kind: 'topup',
    name: 'Virgin Mobile',
    amounts: pesos([20, 30, 50, 100, 150, 200, 300]),
    ...phone,
  },
  {
    code: 'CFE',
    kind: 'bill',
    name: 'CFE (luz)',
    min_cents: 100,
    max_cents: 2_000_000,
    account_label: 'Referencia del recibo (12 a 30 dígitos)',
    account_pattern: '\\d{12,30}',
    lookup: true,
  },
  {
    code: 'TELMEX',
    kind: 'bill',
    name: 'Telmex',
    min_cents: 100,
    max_cents: 1_000_000,
    account_label: 'Teléfono a 10 dígitos',
    account_pattern: '\\d{10}',
    lookup: true,
  },
  {
    code: 'TELCEL_PLAN',
    kind: 'bill',
    name: 'Telcel (plan)',
    min_cents: 100,
    max_cents: 1_000_000,
    ...phone,
  },
  {
    code: 'ATT_PLAN',
    kind: 'bill',
    name: 'AT&T (plan)',
    min_cents: 100,
    max_cents: 1_000_000,
    ...phone,
  },
  {
    code: 'IZZI',
    kind: 'bill',
    name: 'izzi',
    min_cents: 100,
    max_cents: 1_000_000,
    account_label: 'Número de cuenta',
    account_pattern: '\\d{6,20}',
  },
  {
    code: 'TOTALPLAY',
    kind: 'bill',
    name: 'Totalplay',
    min_cents: 100,
    max_cents: 1_000_000,
    account_label: 'Número de cuenta',
    account_pattern: '\\d{6,20}',
  },
  {
    code: 'MEGACABLE',
    kind: 'bill',
    name: 'Megacable',
    min_cents: 100,
    max_cents: 1_000_000,
    account_label: 'Número de contrato',
    account_pattern: '\\d{6,20}',
  },
  {
    code: 'SKY',
    kind: 'bill',
    name: 'SKY',
    min_cents: 100,
    max_cents: 1_000_000,
    account_label: 'Número de cuenta',
    account_pattern: '\\d{6,20}',
  },
];

const delay = () => Number(process.env.AIRTIME_SIMULATED_DELAY_MS ?? 400);
const wait = () => new Promise((r) => setTimeout(r, delay()));
// Lo que «el proveedor» ya procesó y cuántas veces se intentó cada operación, en memoria.
const processed = new Map<string, ProviderOutcome>();
const sends = new Map<string, number>();
const suffix = (r: SendRequest) => r.account.slice(-4);
let counter = 0;
const approve = (r: SendRequest): ProviderOutcome => {
  counter++;
  const outcome: ProviderOutcome = {
    outcome: 'approved',
    provider_reference: `SIM-${Date.now().toString(36).toUpperCase()}${counter}`,
    authorization_code: String(100000 + ((counter * 7919) % 900000)),
    message: 'Operación aprobada (modo de prueba).',
  };
  processed.set(r.id, outcome);
  return outcome;
};

export const simulatedProvider: AirtimeProvider = {
  id: 'simulated',
  testMode: true,
  label: 'Modo de prueba (simulado)',
  async catalog() {
    return products;
  },
  async send(r) {
    await wait();
    const n = (sends.get(r.id) ?? 0) + 1;
    sends.set(r.id, n);
    if (processed.has(r.id)) return processed.get(r.id)!;
    switch (suffix(r)) {
      case '0000': {
        const outcome: ProviderOutcome = {
          outcome: 'rejected',
          code: 'SIM_INVALID',
          message:
            r.kind === 'topup'
              ? 'El número no es válido para esta compañía.'
              : 'La referencia no existe o ya está pagada.',
        };
        processed.set(r.id, outcome);
        return outcome;
      }
      case '1111':
        if (n === 1) {
          approve(r);
          return {
            outcome: 'unknown',
            code: 'SIM_TIMEOUT',
            message: 'El proveedor no respondió a tiempo.',
          };
        }
        break;
      case '2222':
        if (n === 1)
          return {
            outcome: 'unknown',
            code: 'SIM_TIMEOUT',
            message: 'El proveedor no respondió a tiempo.',
          };
        break;
      case '3333':
        if (n === 1)
          return {
            outcome: 'not_sent',
            code: 'SIM_UNAVAILABLE',
            message: 'El proveedor no está disponible.',
          };
        break;
      case '4444':
        return {
          outcome: 'unknown',
          code: 'SIM_TIMEOUT',
          message: 'El proveedor no respondió a tiempo.',
        };
    }
    return approve(r);
  },
  async status(r) {
    await wait();
    if (suffix(r) === '4444')
      return {
        outcome: 'unknown',
        code: 'SIM_TIMEOUT',
        message: 'El proveedor no respondió la consulta.',
      };
    return processed.get(r.id) ?? { outcome: 'not_found' };
  },
  async lookupBill(_code, account) {
    await wait();
    // Un adeudo estable para cada referencia, entre $100 y $2,099.
    const digits = [...account].reduce((s, d) => s + Number(d), 0);
    return {
      amount_cents: BigInt(((digits * 37) % 2000) * 100 + 10_000 + (digits % 2 ? 50 : 0)),
      detail: 'Adeudo simulado',
    };
  },
  async balance() {
    return { balance_cents: 500_000n };
  },
};
