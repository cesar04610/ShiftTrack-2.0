import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, BellRing, ImagePlus, Trash2, Tv, Unplug } from 'lucide-react';
import { request, uploadPromotion } from './api';
import { shrink } from './SupplierTickets';

type Promotion = { id: string; name: string; seconds: number; image: string };
type Screen = {
  id: string;
  name: string;
  orders: boolean;
  last_seen_at: string | null;
  online: boolean;
};
const durations = [5, 8, 10, 15, 20, 30, 60];

// Promociones: the images that the televisions of this branch show, and which televisions those are.
export default function Promotions({
  branchId,
  branchName,
  timezone,
  online,
  onError,
  onMessage,
}: {
  branchId: string;
  branchName: string;
  timezone: string;
  online: boolean;
  onError: (e: unknown) => void;
  onMessage: (text: string) => void;
}) {
  const [data, setData] = useState<{ promotions: Promotion[]; screens: Screen[] } | null>(null),
    [busy, setBusy] = useState(''),
    [confirming, setConfirming] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const load = () => request(`/promotions?branch_id=${branchId}`).then(setData);
  useEffect(() => {
    if (!online) return;
    load().catch(onError);
    // So that a television that is turned on or off is noticed.
    const timer = setInterval(() => void load().catch(() => {}), 30_000);
    return () => clearInterval(timer);
  }, [branchId, online]);
  const when = (value: string) =>
    new Intl.DateTimeFormat('es-MX', {
      timeZone: timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  async function act(work: () => Promise<unknown>, done?: string, label = 'Guardando…') {
    setBusy(label);
    setConfirming('');
    try {
      await work();
      if (done) onMessage(done);
      return true;
    } catch (e) {
      onError(e);
      return false;
    } finally {
      // Also after a failure: some of the images may have been saved.
      await load().catch(() => {});
      setBusy('');
    }
  }
  function add(input: HTMLInputElement) {
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length) return;
    void act(
      async () => {
        for (const [i, file] of files.entries()) {
          setBusy(files.length > 1 ? `Subiendo ${i + 1} de ${files.length}…` : 'Subiendo…');
          await uploadPromotion(
            branchId,
            file.name.replace(/\.[^.]+$/, '').slice(0, 80),
            await shrink(file, 1920, 0.92),
          );
        }
      },
      files.length > 1 ? `Se agregaron ${files.length} promociones.` : 'Promoción agregada.',
      'Subiendo…',
    );
  }
  function move(from: number, to: number) {
    const ids = data!.promotions.map((p) => p.id);
    ids.splice(to, 0, ...ids.splice(from, 1));
    void act(() => request('/promotions/order', { branch_id: branchId, ids }));
  }
  async function link(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      values = new FormData(form);
    const linked = await act(
      () =>
        request('/promotions/screens', {
          branch_id: branchId,
          code: String(values.get('code')),
          name: String(values.get('name')),
        }),
      'Televisión vinculada. En unos segundos empieza a mostrar las promociones.',
    );
    if (linked) form.reset();
  }
  const confirm = (key: string, question: string, label: string, path: string, done: string) => (
    <div className="ai-confirm" role="group" aria-label={question}>
      <span>{question}</span>
      <button
        className="secondary danger"
        disabled={!!busy}
        onClick={() => void act(() => request(path, { branch_id: branchId }), done)}
      >
        {label}
      </button>
      <button className="text-button" onClick={() => setConfirming('')}>
        Cancelar
      </button>
    </div>
  );
  if (!online)
    return <div className="notice">Conéctate a Internet para administrar las promociones.</div>;
  if (!data) return <p className="ai-note">Cargando…</p>;
  const { promotions, screens } = data;
  return (
    <>
      <section className="card promotions">
        <div className="card-title promotions-title">
          <div>
            <h2>Imágenes de {branchName}</h2>
            <p>
              Pasan en este orden en las televisiones de la sucursal. Se ven mejor en horizontal, de
              1920 × 1080. Los cambios llegan solos en menos de un minuto.
            </p>
          </div>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            hidden
            aria-label="Elegir imágenes de promociones"
            onChange={(e) => add(e.currentTarget)}
          />
          <button className="primary" disabled={!!busy} onClick={() => picker.current?.click()}>
            <ImagePlus size={17} />
            {busy.startsWith('Subiendo') ? busy : 'Agregar imágenes'}
          </button>
        </div>
        {promotions.length ? (
          <ol className="promotion-list">
            {promotions.map((p, i) => (
              <li key={p.id} aria-label={p.name}>
                <img src={`${p.image}/small`} alt="" loading="lazy" />
                <strong>
                  {i + 1}. {p.name}
                </strong>
                {confirming === p.id ? (
                  confirm(
                    p.id,
                    '¿Eliminar esta promoción?',
                    'Eliminar',
                    `/promotions/${p.id}/delete`,
                    'Promoción eliminada.',
                  )
                ) : (
                  <div className="promotion-actions">
                    <label>
                      Duración
                      <select
                        value={p.seconds}
                        disabled={!!busy}
                        onChange={(e) => {
                          const seconds = Number(e.target.value);
                          void act(() =>
                            request(`/promotions/${p.id}`, { branch_id: branchId, seconds }),
                          );
                        }}
                      >
                        {[...new Set([...durations, p.seconds])]
                          .sort((a, b) => a - b)
                          .map((s) => (
                            <option key={s} value={s}>
                              {s} segundos
                            </option>
                          ))}
                      </select>
                    </label>
                    <button
                      className="icon-button"
                      aria-label={`Subir ${p.name}`}
                      disabled={!!busy || !i}
                      onClick={() => move(i, i - 1)}
                    >
                      <ArrowUp size={18} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={`Bajar ${p.name}`}
                      disabled={!!busy || i === promotions.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      <ArrowDown size={18} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={`Eliminar ${p.name}`}
                      disabled={!!busy}
                      onClick={() => setConfirming(p.id)}
                    >
                      <Trash2 size={18} />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <div className="empty">
            <Tv size={30} />
            <p>Todavía no hay promociones en esta sucursal.</p>
          </div>
        )}
      </section>
      <section className="card promotions">
        <div className="card-title">
          <h2>Televisiones</h2>
          <p>
            En la televisión abre <strong>{window.location.origin}/tv</strong> y escribe aquí el
            código que muestra. Solo se hace una vez por televisión. Con los avisos encendidos, cada
            pedido en línea nuevo aparece con sonido y solo con su número, hasta que alguien lo
            acepta o pasa un minuto.
          </p>
        </div>
        <form className="screen-form" onSubmit={(e) => void link(e)}>
          <label>
            Código de la televisión
            <input name="code" inputMode="numeric" autoComplete="off" required maxLength={9} />
          </label>
          <label>
            Nombre
            <input name="name" placeholder="Entrada" autoComplete="off" required maxLength={60} />
          </label>
          <button className="primary" disabled={!!busy}>
            Vincular televisión
          </button>
        </form>
        {screens.length ? (
          <ul className="ai-list">
            {screens.map((s) => (
              <li key={s.id} aria-label={s.name}>
                <i>
                  <Tv size={18} />
                </i>
                <div>
                  <strong>{s.name}</strong>
                  <small>
                    {s.online
                      ? 'Encendida'
                      : s.last_seen_at
                        ? `Sin conexión desde ${when(s.last_seen_at)}`
                        : 'Todavía no se conecta'}
                  </small>
                </div>
                {confirming === s.id ? (
                  confirm(
                    s.id,
                    '¿Dejar de usar esta televisión?',
                    'Desvincular',
                    `/promotions/screens/${s.id}/delete`,
                    'Televisión desvinculada.',
                  )
                ) : (
                  <div className="screen-actions">
                    <label>
                      <input
                        type="checkbox"
                        checked={s.orders}
                        disabled={!!busy}
                        onChange={(e) => {
                          const orders = e.target.checked;
                          void act(() =>
                            request(`/promotions/screens/${s.id}`, { branch_id: branchId, orders }),
                          );
                        }}
                      />
                      Avisos de pedidos
                    </label>
                    <button
                      className="secondary"
                      disabled={!!busy || !s.online}
                      onClick={() =>
                        void act(
                          () =>
                            request(`/promotions/screens/${s.id}`, {
                              branch_id: branchId,
                              test: true,
                            }),
                          'El aviso de prueba aparece en la televisión en unos segundos.',
                        )
                      }
                    >
                      <BellRing size={15} /> Probar aviso
                    </button>
                    <button
                      className="secondary"
                      disabled={!!busy}
                      onClick={() => setConfirming(s.id)}
                    >
                      <Unplug size={15} /> Desvincular
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="ai-note">Todavía no hay televisiones vinculadas.</p>
        )}
      </section>
    </>
  );
}
