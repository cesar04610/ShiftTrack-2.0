import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { money, parseMoney } from '../../../packages/domain/index.js';
import { ApiError, request } from './api';

// Recargas de tiempo aire y pagos de servicios (CFE, Telcel, AT&T…) a través del proveedor que
// configure el servidor (Sivetel o el modo de prueba). Requieren conexión: cada operación se
// confirma en línea y queda registrada con su folio para el ticket y el corte.

type Product = {
  code: string;
  kind: 'topup' | 'bill';
  name: string;
  amounts?: number[];
  min_cents?: number;
  max_cents?: number;
  account_label: string;
  account_pattern: string;
  lookup?: boolean;
};
type Catalog =
  | { enabled: false; reason: string; products: [] }
  | {
      enabled: true;
      provider: string;
      label: string;
      test_mode: boolean;
      bill_fee_cents: string;
      products: Product[];
    };
export type AirtimeOperation = {
  id: string;
  folio: number;
  folio_label: string;
  user_id: string;
  user_name: string;
  register_number: number;
  kind: 'topup' | 'bill';
  provider: string;
  test_mode: boolean;
  product_code: string;
  product_name: string;
  account: string;
  amount_cents: string;
  fee_cents: string;
  total_cents: string;
  payment: 'cash' | 'card';
  received_cents: string;
  change_cents: string;
  status: 'pending' | 'approved' | 'rejected';
  provider_reference: string | null;
  authorization_code: string | null;
  message: string | null;
  attempts: number;
  created_at: string;
  resolved_at: string | null;
  attempts_detail?: any[];
};
type Body = {
  branch_id: string;
  id: string;
  product_code: string;
  account: string;
  amount_cents: string;
  payment: 'cash' | 'card';
  received_cents: string;
};
type Stage =
  | null
  | { type: 'confirm'; body: Body; product: Product; total: bigint }
  | { type: 'sending'; body: Body }
  | { type: 'lost'; body: Body; message: string }
  | { type: 'result'; operation: AirtimeOperation };

const pesos = (cents: number | bigint | string) => money(String(cents));
const digits = (value: string) => value.replace(/[\s-]/g, '');
// 614 123 4567: los números de 10 dígitos se leen mejor en grupos.
export const showAccount = (account: string) =>
  /^\d{10}$/.test(account) ? account.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3') : account;
const statusLabel = { approved: 'Aprobada', rejected: 'Rechazada', pending: 'En verificación' };
const kindLabel = { topup: 'Recarga de tiempo aire', bill: 'Pago de servicio' };
const SIMULATED_CASES: [string, string][] = [
  ['0000', 'rechazada por el proveedor'],
  ['1111', 'sin respuesta al enviar; la verificación la aprueba'],
  ['2222', 'el proveedor no la recibió y se reenvía'],
  ['3333', 'proveedor no disponible; el reintento se aprueba'],
  ['4444', 'queda en verificación'],
];
const toCents = (value: string) => {
  try {
    return BigInt(parseMoney(value.trim()));
  } catch {
    return null;
  }
};

export type AirtimeSummary = {
  count: number;
  total: bigint;
  cash: bigint;
  card: bigint;
  pending: number;
  pendingTotal: bigint;
};
// Lo cobrado en recargas y servicios desde el último corte de esta persona (máximo 24 horas).
export function airtimeTurn(data: any, userId: string): AirtimeSummary {
  const lastCut = Math.max(
    Date.now() - 86_400_000,
    ...(data?.cuts || [])
      .filter((c: any) => c.user_id === userId)
      .map((c: any) => Date.parse(c.occurred_at) || 0),
  );
  const summary = { count: 0, total: 0n, cash: 0n, card: 0n, pending: 0, pendingTotal: 0n };
  for (const op of data?.airtime || []) {
    if (!(Date.parse(op.created_at) > lastCut)) continue;
    const amount = BigInt(op.total_cents);
    if (op.status === 'pending') {
      summary.pending++;
      summary.pendingTotal += amount;
    } else if (op.status === 'approved') {
      summary.count++;
      summary.total += amount;
      summary[op.payment === 'card' ? 'card' : 'cash'] += amount;
    }
  }
  return summary;
}
export function AirtimeTurn({ summary }: { summary: AirtimeSummary }) {
  return (
    <>
      <div className="turn-sales">
        <div>
          <span>Total cobrado</span>
          <strong>{pesos(summary.total)}</strong>
          <small>
            {summary.count} {summary.count === 1 ? 'operación aprobada' : 'operaciones aprobadas'}
          </small>
        </div>
        <div>
          <span>En efectivo</span>
          <strong>{pesos(summary.cash)}</strong>
          <small>Está en tu caja</small>
        </div>
        <div>
          <span>Con tarjeta</span>
          <strong>{pesos(summary.card)}</strong>
          <small>Vouchers de la terminal</small>
        </div>
      </div>
      {summary.pending > 0 && (
        <div className="error">
          {summary.pending === 1 ? 'Hay 1 operación' : `Hay ${summary.pending} operaciones`} en
          verificación por {pesos(summary.pendingTotal)}. Verifícalas en Recargas y servicios antes
          de hacer tu corte.
        </div>
      )}
    </>
  );
}

function Dialog({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="modal-backdrop">
      <div className="pos-dialog" role="dialog" aria-modal="true" aria-labelledby={id}>
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

// Ticket para impresora de tickets: se imprime solo este bloque (ver .airtime-ticket en styles.css).
function Ticket({
  op,
  branchName,
  timezone,
}: {
  op: AirtimeOperation;
  branchName: string;
  timezone: string;
}) {
  const when = new Intl.DateTimeFormat('es-MX', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: timezone,
  }).format(new Date(op.created_at));
  const row = (label: string, value: ReactNode) => (
    <div className="ticket-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
  return (
    <div className="airtime-ticket">
      <h3>{branchName}</h3>
      <p>{kindLabel[op.kind].toUpperCase()}</p>
      {op.test_mode && <p className="ticket-test">*** MODO DE PRUEBA · SIN VALOR ***</p>}
      {row('Folio', op.folio_label)}
      {row('Fecha', when)}
      {row('Caja', `${op.register_number} · ${op.user_name}`)}
      <hr />
      {row(op.kind === 'bill' ? 'Servicio' : 'Compañía', op.product_name)}
      {row(op.kind === 'bill' ? 'Referencia' : 'Número', showAccount(op.account))}
      {row('Monto', pesos(op.amount_cents))}
      {op.fee_cents !== '0' && row('Comisión', pesos(op.fee_cents))}
      {row('Total', pesos(op.total_cents))}
      {op.payment === 'cash'
        ? row('Efectivo', `${pesos(op.received_cents)} · cambio ${pesos(op.change_cents)}`)
        : row('Pago', 'Tarjeta')}
      <hr />
      {row('Estado', statusLabel[op.status])}
      {op.authorization_code && row('Autorización', op.authorization_code)}
      {op.provider_reference && row('Ref. proveedor', op.provider_reference)}
      {op.status !== 'approved' && op.message && <p>{op.message}</p>}
      <p>Conserve este ticket para cualquier aclaración.</p>
    </div>
  );
}
function usePrinter(branchName: string, timezone: string) {
  const [printing, setPrinting] = useState<AirtimeOperation | null>(null);
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add('printing-ticket');
    const done = () => {
      document.body.classList.remove('printing-ticket');
      setPrinting(null);
    };
    // Deja que el ticket se pinte antes de abrir el diálogo de impresión.
    const timer = setTimeout(() => {
      window.addEventListener('afterprint', done, { once: true });
      window.print();
      setTimeout(done, 1000);
    }, 50);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('afterprint', done);
      document.body.classList.remove('printing-ticket');
    };
  }, [printing]);
  const portal = printing
    ? createPortal(
        <div className="ticket-print">
          <Ticket op={printing} branchName={branchName} timezone={timezone} />
        </div>,
        document.body,
      )
    : null;
  return { print: setPrinting, portal };
}

function Result({
  op,
  checking,
  onCheck,
  onPrint,
  onClose,
}: {
  op: AirtimeOperation;
  checking: boolean;
  onCheck: () => void;
  onPrint: () => void;
  onClose: () => void;
}) {
  if (op.status === 'approved')
    return (
      <Dialog
        title={`${op.kind === 'bill' ? 'Pago aprobado' : 'Recarga aprobada'} · ${op.folio_label}`}
      >
        <div className="pos-amount big">
          <span>{op.payment === 'cash' ? 'Cambio' : 'Cobrado con tarjeta'}</span>
          <strong>{pesos(op.payment === 'cash' ? op.change_cents : op.total_cents)}</strong>
        </div>
        <p>
          {op.product_name} · {showAccount(op.account)} · {pesos(op.total_cents)}
          <br />
          Autorización <strong>{op.authorization_code || '—'}</strong>
        </p>
        {op.test_mode && <p className="pos-hint">Modo de prueba: no se movió dinero real.</p>}
        <div className="modal-actions">
          <button className="secondary" onClick={onClose}>
            Terminar
          </button>
          <button className="primary" onClick={onPrint} autoFocus>
            Imprimir ticket
          </button>
        </div>
      </Dialog>
    );
  if (op.status === 'rejected')
    return (
      <Dialog title={`Operación rechazada · ${op.folio_label}`}>
        <div className="error" role="alert">
          {op.message || 'El proveedor rechazó la operación.'}
        </div>
        <p>
          No se aplicó. {op.payment === 'cash' ? 'Devuelve' : 'Cancela el cobro de'}{' '}
          <strong>{pesos(op.total_cents)}</strong> al cliente.
        </p>
        <div className="modal-actions">
          <button className="secondary" onClick={onPrint}>
            Imprimir comprobante
          </button>
          <button className="primary" onClick={onClose} autoFocus>
            Entendido
          </button>
        </div>
      </Dialog>
    );
  return (
    <Dialog title={`En verificación · ${op.folio_label}`}>
      <div className="notice">
        El proveedor todavía no confirma si la operación se aplicó. No entregues ni devuelvas el
        dinero aún: pide al cliente que espere.
      </div>
      <p>
        {op.product_name} · {showAccount(op.account)} · {pesos(op.total_cents)}
      </p>
      <p className="pos-hint">
        Mostrador vuelve a preguntar solo cada pocos segundos y no la reenvía sin confirmar que el
        proveedor no la tiene, así que no se cobra dos veces. Si sigue así, queda en tu lista y se
        verifica más tarde.
      </p>
      <div className="modal-actions">
        <button className="secondary" onClick={onClose}>
          Cerrar
        </button>
        <button className="primary" onClick={onCheck} disabled={checking} autoFocus>
          {checking ? 'Verificando…' : 'Verificar de nuevo'}
        </button>
      </div>
    </Dialog>
  );
}

function useCatalog(branchId: string, online: boolean) {
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    if (!online) return;
    request(`/airtime/catalog?branch_id=${branchId}`)
      .then((c) => current && setCatalog(c))
      .catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [branchId, online]);
  return { catalog, error };
}

export default function AirtimeScreen({
  branchId,
  branchName,
  timezone,
  registerNumber,
  canSell,
  online,
  onChanged,
}: {
  branchId: string;
  branchName: string;
  timezone: string;
  registerNumber: number | null;
  canSell: boolean;
  online: boolean;
  onChanged: () => void;
}) {
  const { catalog, error: catalogError } = useCatalog(branchId, online);
  const [kind, setKind] = useState<'topup' | 'bill'>('topup'),
    [code, setCode] = useState(''),
    [amount, setAmount] = useState<number | null>(null),
    [billAmount, setBillAmount] = useState(''),
    [account, setAccount] = useState(''),
    [account2, setAccount2] = useState(''),
    [payment, setPayment] = useState<'cash' | 'card'>('cash'),
    [received, setReceived] = useState(''),
    [error, setError] = useState(''),
    [lookup, setLookup] = useState(''),
    [stage, setStage] = useState<Stage>(null),
    [checking, setChecking] = useState(false),
    [recent, setRecent] = useState<AirtimeOperation[] | null>(null);
  const { print, portal } = usePrinter(branchName, timezone);
  const ids = { account: useId(), account2: useId(), amount: useId(), received: useId() };
  const products = useMemo(
    () => (catalog?.enabled ? catalog.products.filter((p) => p.kind === kind) : []),
    [catalog, kind],
  );
  const product = products.find((p) => p.code === code);
  const fee = catalog?.enabled && kind === 'bill' ? BigInt(catalog.bill_fee_cents) : 0n;
  const amountCents =
    kind === 'topup' ? (amount == null ? null : BigInt(amount)) : toCents(billAmount);
  const total = amountCents == null ? null : amountCents + fee;
  const receivedCents = payment === 'card' ? total : received.trim() ? toCents(received) : total;

  const loadRecent = useCallback(() => {
    if (!online) return;
    request(`/airtime/operations?branch_id=${branchId}`)
      .then((r) => setRecent(r.operations))
      .catch(() => {});
  }, [branchId, online]);
  useEffect(loadRecent, [loadRecent]);

  function reset() {
    setAmount(null);
    setBillAmount('');
    setAccount('');
    setAccount2('');
    setReceived('');
    setPayment('cash');
    setLookup('');
    setError('');
  }
  function choose(next: 'topup' | 'bill') {
    setKind(next);
    setCode('');
    reset();
  }

  function review() {
    setError('');
    if (!product) return setError(kind === 'topup' ? 'Elige la compañía.' : 'Elige el servicio.');
    const clean = digits(account);
    if (!new RegExp(`^(?:${product.account_pattern})$`).test(clean))
      return setError(`Revisa el dato: ${product.account_label.toLowerCase()}.`);
    if (clean !== digits(account2))
      return setError('Los dos números no coinciden. Escríbelo otra vez para confirmar.');
    if (amountCents == null || amountCents <= 0n)
      return setError(kind === 'topup' ? 'Elige el monto.' : 'Escribe el monto a pagar.');
    if (
      kind === 'bill' &&
      (amountCents < BigInt(product.min_cents ?? 1) ||
        amountCents > BigInt(product.max_cents ?? 2_000_000))
    )
      return setError(
        `El monto debe estar entre ${pesos(product.min_cents ?? 1)} y ${pesos(product.max_cents ?? 2_000_000)}.`,
      );
    if (receivedCents == null || total == null || receivedCents < total)
      return setError('La cantidad recibida no cubre el total.');
    setStage({
      type: 'confirm',
      product,
      total,
      body: {
        branch_id: branchId,
        id: crypto.randomUUID(),
        product_code: product.code,
        account: clean,
        amount_cents: amountCents.toString(),
        payment,
        received_cents: receivedCents.toString(),
      },
    });
  }

  async function send(body: Body) {
    setStage({ type: 'sending', body });
    try {
      // Hasta dos minutos: el proveedor puede tardar y el servidor reintenta antes de responder.
      const operation = await request('/airtime/operations', body, undefined, 120_000);
      setStage({ type: 'result', operation });
      loadRecent();
      onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK')
        setStage({
          type: 'lost',
          body,
          message: 'No se pudo confirmar si la operación llegó al servidor.',
        });
      else {
        setStage(null);
        setError((e as Error).message);
      }
    }
  }
  const check = useCallback(
    async (id: string) => {
      setChecking(true);
      try {
        const operation = await request(
          `/airtime/operations/${id}/check`,
          { branch_id: branchId },
          undefined,
          120_000,
        );
        setStage((s) =>
          s?.type === 'result' && s.operation.id === id ? { type: 'result', operation } : s,
        );
        loadRecent();
        if (operation.status !== 'pending') onChanged();
        return operation as AirtimeOperation;
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setChecking(false);
      }
    },
    [branchId, loadRecent, onChanged],
  );
  // Mientras la ventana de resultado muestre una operación en verificación, se consulta sola.
  const polls = useRef(0);
  const pendingId =
    stage?.type === 'result' && stage.operation.status === 'pending' ? stage.operation.id : null;
  useEffect(() => {
    polls.current = 0;
    if (!pendingId) return;
    const timer = setInterval(() => {
      if (++polls.current > 6) return clearInterval(timer);
      void check(pendingId);
    }, 10_000);
    return () => clearInterval(timer);
  }, [pendingId, check]);

  async function findBill() {
    if (!product) return;
    setLookup('Consultando…');
    setError('');
    try {
      const r = await request('/airtime/bill-lookup', {
        branch_id: branchId,
        product_code: product.code,
        account: digits(account),
      });
      setBillAmount((Number(r.amount_cents) / 100).toFixed(2));
      setLookup(`Adeudo: ${pesos(r.amount_cents)}${r.detail ? ` · ${r.detail}` : ''}`);
    } catch (e) {
      setLookup('');
      setError((e as Error).message);
    }
  }

  const hour = (value: string) =>
    new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: timezone }).format(
      new Date(value),
    );
  const blocked = !online
    ? 'Las recargas y los pagos de servicios necesitan conexión a Internet.'
    : !registerNumber || !canSell
      ? 'Selecciona tu caja para cobrar recargas y servicios.'
      : catalog && !catalog.enabled
        ? catalog.reason
        : catalogError;

  return (
    <>
      {portal}
      {catalog?.enabled && catalog.test_mode && (
        <div className="notice airtime-test" role="status">
          <div>
            <strong>Modo de prueba:</strong> las operaciones no mueven dinero real ni llegan a la
            compañía. Para probar cada caso, termina el número o la referencia en{' '}
            {SIMULATED_CASES.map(([end, text], i) => (
              <span key={end}>
                {i ? '; ' : ''}
                <strong>…{end}</strong> {text}
              </span>
            ))}
            .
          </div>
        </div>
      )}
      {blocked && <div className="error">{blocked}</div>}
      <section className="card">
        <div className="airtime-tabs" role="tablist">
          {(
            [
              ['topup', 'Recarga de tiempo aire'],
              ['bill', 'Pago de servicio'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              role="tab"
              aria-selected={kind === value}
              className={kind === value ? 'primary' : 'secondary'}
              onClick={() => choose(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {catalog?.enabled && (
          <fieldset className="airtime-form" disabled={!!blocked}>
            <legend>{kind === 'topup' ? 'Compañía' : 'Servicio'}</legend>
            <div
              className="airtime-choices"
              role="radiogroup"
              aria-label={kind === 'topup' ? 'Compañía' : 'Servicio'}
            >
              {products.map((p) => (
                <button
                  type="button"
                  key={p.code}
                  role="radio"
                  aria-checked={code === p.code}
                  className={code === p.code ? 'primary' : 'secondary'}
                  onClick={() => {
                    setCode(p.code);
                    setAmount(null);
                    setLookup('');
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
            {product && (
              <>
                <div className="airtime-fields">
                  <div className="field">
                    <label htmlFor={ids.account}>{product.account_label}</label>
                    <input
                      id={ids.account}
                      inputMode="numeric"
                      autoComplete="off"
                      value={account}
                      onChange={(e) => setAccount(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={ids.account2}>Confírmalo</label>
                    <input
                      id={ids.account2}
                      inputMode="numeric"
                      autoComplete="off"
                      value={account2}
                      onPaste={(e) => e.preventDefault()}
                      onChange={(e) => setAccount2(e.target.value)}
                    />
                  </div>
                </div>
                {product.kind === 'topup' ? (
                  <>
                    <p className="airtime-label">Monto</p>
                    <div className="airtime-choices amounts" role="radiogroup" aria-label="Monto">
                      {product.amounts!.map((value) => (
                        <button
                          type="button"
                          key={value}
                          role="radio"
                          aria-checked={amount === value}
                          className={amount === value ? 'primary' : 'secondary'}
                          onClick={() => setAmount(value)}
                        >
                          {pesos(value)}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="airtime-fields">
                    <div className="field">
                      <label htmlFor={ids.amount}>Monto a pagar · MXN</label>
                      <input
                        id={ids.amount}
                        inputMode="decimal"
                        value={billAmount}
                        onChange={(e) => setBillAmount(e.target.value)}
                      />
                    </div>
                    {product.lookup && (
                      <div className="field">
                        <span>&nbsp;</span>
                        <button type="button" className="secondary" onClick={findBill}>
                          Consultar adeudo
                        </button>
                      </div>
                    )}
                    {lookup && <p className="pos-hint">{lookup}</p>}
                  </div>
                )}
                <div className="pos-payment" role="radiogroup" aria-label="Tipo de pago">
                  {(
                    [
                      ['cash', 'Efectivo'],
                      ['card', 'Tarjeta'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      type="button"
                      key={value}
                      role="radio"
                      aria-checked={payment === value}
                      className={payment === value ? 'primary' : 'secondary'}
                      onClick={() => setPayment(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {payment === 'cash' && (
                  <div className="field">
                    <label htmlFor={ids.received}>Paga con · MXN (vacío = pago exacto)</label>
                    <input
                      id={ids.received}
                      inputMode="decimal"
                      value={received}
                      onChange={(e) => setReceived(e.target.value)}
                    />
                  </div>
                )}
                <div className="pos-amount">
                  <span>Total{fee > 0n ? ` (incluye comisión de ${pesos(fee)})` : ''}</span>
                  <strong>{total == null ? '—' : pesos(total)}</strong>
                </div>
                {error && (
                  <div className="error" role="alert">
                    {error}
                  </div>
                )}
                <button type="button" className="primary" onClick={review}>
                  Cobrar
                </button>
              </>
            )}
          </fieldset>
        )}
        {online && !catalog && !catalogError && <p>Cargando compañías y servicios…</p>}
      </section>
      <section className="card">
        <div className="card-title">
          <h2>Tus operaciones de las últimas 24 horas</h2>
          <p>Las aprobadas se suman en Mi corte. Reimprime el ticket o verifica las pendientes.</p>
        </div>
        {!online && <p className="pos-empty">Conecta a Internet para consultarlas.</p>}
        {recent && !recent.length && <p className="pos-empty">Todavía no hay operaciones.</p>}
        {recent && recent.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Folio</th>
                  <th>Hora</th>
                  <th>Compañía o servicio</th>
                  <th>Número o referencia</th>
                  <th>Total</th>
                  <th>Estado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {recent.map((op) => (
                  <tr key={op.id}>
                    <td>{op.folio_label}</td>
                    <td>{hour(op.created_at)}</td>
                    <td>{op.product_name}</td>
                    <td>{showAccount(op.account)}</td>
                    <td>{pesos(op.total_cents)}</td>
                    <td>
                      <span className={`badge airtime-${op.status}`}>{statusLabel[op.status]}</span>
                    </td>
                    <td>
                      {op.status === 'pending' ? (
                        <button
                          className="text-button"
                          disabled={checking}
                          onClick={async () => {
                            const updated = await check(op.id);
                            if (updated) setStage({ type: 'result', operation: updated });
                          }}
                        >
                          Verificar
                        </button>
                      ) : (
                        <button className="text-button" onClick={() => print(op)}>
                          Ticket
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {stage?.type === 'confirm' && (
        <Dialog title="Confirma con el cliente">
          <div className="pos-amount">
            <span>{stage.product.name}</span>
            <strong>{pesos(stage.total)}</strong>
          </div>
          <p>
            {stage.product.kind === 'topup' ? 'Recarga de ' : 'Pago de '}
            <strong>{pesos(stage.body.amount_cents)}</strong>{' '}
            {stage.product.kind === 'topup' ? 'al número' : 'a la referencia'}{' '}
            <strong className="airtime-account">{showAccount(stage.body.account)}</strong>
          </p>
          <p>
            {stage.body.payment === 'card'
              ? 'Pago con tarjeta.'
              : `Paga con ${pesos(stage.body.received_cents)} · cambio ${pesos(BigInt(stage.body.received_cents) - stage.total)}.`}
          </p>
          <p className="pos-hint">Una recarga aplicada no se puede cancelar.</p>
          <div className="modal-actions">
            <button className="secondary" onClick={() => setStage(null)}>
              Corregir
            </button>
            <button className="primary" onClick={() => send(stage.body)} autoFocus>
              Confirmar y enviar
            </button>
          </div>
        </Dialog>
      )}
      {stage?.type === 'sending' && (
        <Dialog title="Enviando al proveedor…">
          <p>Espera la respuesta. No cierres esta pantalla ni repitas la operación.</p>
        </Dialog>
      )}
      {stage?.type === 'lost' && (
        <Dialog title="Sin confirmación">
          <div className="error">{stage.message}</div>
          <p>
            Reintentar es seguro: Mostrador reconoce la operación y no la cobra dos veces. No
            entregues ni devuelvas el dinero hasta tener respuesta.
          </p>
          <div className="modal-actions">
            <button className="secondary" onClick={() => setStage(null)}>
              Cerrar
            </button>
            <button className="primary" onClick={() => send(stage.body)} autoFocus>
              Reintentar
            </button>
          </div>
        </Dialog>
      )}
      {stage?.type === 'result' && (
        <Result
          op={stage.operation}
          checking={checking}
          onCheck={() => void check(stage.operation.id)}
          onPrint={() => print(stage.operation)}
          onClose={() => {
            if (stage.operation.status !== 'pending') reset();
            setStage(null);
          }}
        />
      )}
    </>
  );
}

// Para administración (en Productos): operaciones de un día de trabajo, por cajero, con el detalle
// de cada intento con el proveedor.
export function AirtimeAdmin({
  branchId,
  branchName,
  online,
  timezone,
  today,
}: {
  branchId: string;
  branchName: string;
  online: boolean;
  timezone: string;
  today: string;
}) {
  const { catalog } = useCatalog(branchId, online);
  const [date, setDate] = useState(today),
    [operations, setOperations] = useState<AirtimeOperation[] | null>(null),
    [balance, setBalance] = useState(''),
    [detail, setDetail] = useState<Record<string, any[]>>({}),
    [error, setError] = useState('');
  const { print, portal } = usePrinter(branchName, timezone);
  const dateId = useId();
  useEffect(() => {
    let current = true;
    setOperations(null);
    setError('');
    if (!online || !date) return;
    request(`/airtime/operations?branch_id=${branchId}&date=${date}`)
      .then((r) => current && setOperations(r.operations))
      .catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [branchId, date, online]);
  useEffect(() => {
    if (!online || !catalog?.enabled) return;
    request(`/airtime/balance?branch_id=${branchId}`)
      .then((r) => setBalance(pesos(r.balance_cents)))
      .catch(() => setBalance(''));
  }, [branchId, online, catalog]);
  const cashiers = useMemo(() => {
    const totals = new Map<
      string,
      { name: string; count: number; cash: bigint; card: bigint; pending: number }
    >();
    for (const op of operations || []) {
      const row = totals.get(op.user_id) || {
        name: op.user_name,
        count: 0,
        cash: 0n,
        card: 0n,
        pending: 0,
      };
      if (op.status === 'approved') {
        row.count++;
        row[op.payment === 'card' ? 'card' : 'cash'] += BigInt(op.total_cents);
      } else if (op.status === 'pending') row.pending++;
      totals.set(op.user_id, row);
    }
    return [...totals.values()].sort((x, y) => x.name.localeCompare(y.name, 'es'));
  }, [operations]);
  const hour = (value: string) =>
    new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: timezone }).format(
      new Date(value),
    );
  async function open(id: string) {
    if (detail[id]) return;
    try {
      const r = await request(`/airtime/operations/${id}?branch_id=${branchId}`);
      setDetail((d) => ({ ...d, [id]: r.attempts || [] }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="card">
      {portal}
      <div className="card-title">
        <h2>Recargas y pagos de servicios</h2>
        <p>
          {!catalog
            ? 'Operaciones cobradas en las cajas por día de trabajo.'
            : catalog.enabled
              ? `Proveedor: ${catalog.label}${balance ? ` · saldo ${balance}` : ''}`
              : catalog.reason}
        </p>
      </div>
      <div className="field">
        <label htmlFor={dateId}>Día</label>
        <input
          id={dateId}
          type="date"
          value={date}
          max={today}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      {!online && <div className="notice">Conecta a Internet para consultar las operaciones.</div>}
      {error && <div className="error">{error}</div>}
      {online && !error && operations === null && <p>Cargando operaciones…</p>}
      {operations && !operations.length && <p className="pos-empty">No hay operaciones ese día.</p>}
      {operations && operations.length > 0 && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Cajero</th>
                  <th>Aprobadas</th>
                  <th>Efectivo</th>
                  <th>Tarjeta</th>
                  <th>Total</th>
                  <th>En verificación</th>
                </tr>
              </thead>
              <tbody>
                {cashiers.map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td>{c.count}</td>
                    <td>{pesos(c.cash)}</td>
                    <td>{pesos(c.card)}</td>
                    <td>{pesos(c.cash + c.card)}</td>
                    <td>{c.pending || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="sale-list">
            {operations.map((op) => (
              <details
                key={op.id}
                onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && void open(op.id)}
              >
                <summary>
                  <span>
                    {op.folio_label} · {hour(op.created_at)} · Caja {op.register_number} ·{' '}
                    {op.user_name}
                  </span>
                  <span>
                    {op.product_name} ·{' '}
                    <span className={`badge airtime-${op.status}`}>{statusLabel[op.status]}</span>{' '}
                    <strong>{pesos(op.total_cents)}</strong>
                  </span>
                </summary>
                <p>
                  {kindLabel[op.kind]} · {showAccount(op.account)} ·{' '}
                  {op.payment === 'card'
                    ? 'Tarjeta'
                    : `Efectivo ${pesos(op.received_cents)} · cambio ${pesos(op.change_cents)}`}
                  {op.authorization_code ? ` · Autorización ${op.authorization_code}` : ''}
                  {op.provider_reference ? ` · Ref. ${op.provider_reference}` : ''}
                  {op.test_mode ? ' · Modo de prueba' : ''}
                </p>
                {op.message && <p>{op.message}</p>}
                {detail[op.id] && (
                  <ul className="airtime-attempts">
                    {detail[op.id].map((x) => (
                      <li key={x.attempt}>
                        {hour(x.started_at)} · {x.action === 'send' ? 'Envío' : 'Consulta'} ·{' '}
                        {attemptLabel[x.outcome as keyof typeof attemptLabel] || x.outcome}
                        {x.message ? ` · ${x.message}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
                <p>
                  <button className="text-button" onClick={() => print(op)}>
                    Reimprimir ticket
                  </button>
                </p>
              </details>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
const attemptLabel = {
  approved: 'aprobada',
  rejected: 'rechazada',
  unknown: 'sin respuesta',
  not_sent: 'no salió',
  not_found: 'el proveedor no la tiene',
};
