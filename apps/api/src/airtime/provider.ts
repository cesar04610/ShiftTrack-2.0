import { AppError } from '../../../../packages/domain/index.js';
import { simulatedProvider } from './simulated.js';
import { sivetelProvider, sivetelMissing } from './sivetel.js';

// Contrato de un proveedor de recargas y pagos de servicios. El resto de Mostrador (pantallas,
// folios, corte, reintentos) solo conoce esta interfaz, así que cambiar de proveedor o conectar la
// cuenta real de Sivetel es escribir un adaptador, sin tocar lo demás.

export type AirtimeKind = 'topup' | 'bill';
export type AirtimeProduct = {
  code: string;
  kind: AirtimeKind;
  // Compañía o servicio, tal como se muestra al cajero y en el ticket.
  name: string;
  // Recargas: montos fijos que vende la compañía, en centavos.
  amounts?: number[];
  // Servicios: monto libre dentro de este rango, en centavos.
  min_cents?: number;
  max_cents?: number;
  // Lo que se captura: «Número a 10 dígitos», «Referencia del recibo»…
  account_label: string;
  // Expresión regular (completa) que debe cumplir el número o la referencia.
  account_pattern: string;
  // El proveedor puede consultar el adeudo de la referencia antes de cobrar.
  lookup?: boolean;
};

export type SendRequest = {
  // Identificador de Mostrador; viaja como referencia del cliente para que el proveedor no duplique.
  id: string;
  folio: string;
  kind: AirtimeKind;
  product_code: string;
  account: string;
  amount_cents: bigint;
};

// approved / rejected: respuesta definitiva del proveedor.
// unknown: la solicitud pudo llegar, pero no hubo respuesta (tiempo agotado, conexión cortada).
//          Nunca se reenvía sin preguntar antes su estado: podría cobrarse dos veces.
// not_sent: la solicitud no salió (proveedor caído, conexión rechazada): se puede reintentar.
// not_found: (solo al consultar) el proveedor no tiene la operación: se puede reenviar.
export type ProviderOutcome =
  | {
      outcome: 'approved';
      provider_reference?: string;
      authorization_code?: string;
      message?: string;
    }
  | { outcome: 'rejected'; code?: string; message: string }
  | { outcome: 'unknown'; code?: string; message: string }
  | { outcome: 'not_sent'; code?: string; message: string }
  | { outcome: 'not_found'; message?: string };

export interface AirtimeProvider {
  id: string;
  // true: no mueve dinero real; las pantallas y el ticket lo dicen.
  testMode: boolean;
  label: string;
  catalog(): Promise<AirtimeProduct[]>;
  send(request: SendRequest): Promise<ProviderOutcome>;
  status(request: SendRequest): Promise<ProviderOutcome>;
  // Opcionales: no todos los proveedores las ofrecen.
  lookupBill?(
    productCode: string,
    account: string,
  ): Promise<{ amount_cents: bigint; detail?: string }>;
  balance?(): Promise<{ balance_cents: bigint }>;
}

export type ProviderState =
  { enabled: true; provider: AirtimeProvider } | { enabled: false; reason: string };

// AIRTIME_PROVIDER elige el adaptador: simulated (modo de prueba), sivetel u off.
// En producción no hay valor por defecto: sin la variable el módulo queda apagado, para que nadie
// cobre recargas simuladas creyendo que son reales.
export function airtimeProvider(): ProviderState {
  const selected = (
    process.env.AIRTIME_PROVIDER || (process.env.NODE_ENV === 'production' ? 'off' : 'simulated')
  ).toLowerCase();
  if (selected === 'simulated') return { enabled: true, provider: simulatedProvider };
  if (selected === 'sivetel') {
    const missing = sivetelMissing();
    if (missing.length)
      return {
        enabled: false,
        reason: `Falta configurar ${missing.join(', ')} en las variables del servidor.`,
      };
    return { enabled: true, provider: sivetelProvider };
  }
  return {
    enabled: false,
    reason: 'Las recargas y los pagos de servicios no están activados en esta instalación.',
  };
}

export function requireProvider(): AirtimeProvider {
  const state = airtimeProvider();
  if (!state.enabled) throw new AppError('AIRTIME_DISABLED', state.reason, 503);
  return state.provider;
}

// Números configurables por variable; las pruebas los bajan a cero.
export function airtimeTiming() {
  const n = (name: string, fallback: number) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    // Espera máxima de una llamada al proveedor.
    timeoutMs: n('AIRTIME_TIMEOUT_MS', 45_000),
    // Pausa base entre reintentos (se duplica en cada uno).
    retryMs: n('AIRTIME_RETRY_MS', 1_000),
    // Pausa antes de preguntar el estado de una operación sin respuesta.
    statusDelayMs: n('AIRTIME_STATUS_DELAY_MS', 3_000),
  };
}
