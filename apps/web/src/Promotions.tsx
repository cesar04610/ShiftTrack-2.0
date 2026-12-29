import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, BellRing, Film, ImagePlus, Trash2, Tv, Unplug } from 'lucide-react';
import { request, uploadPromotion, uploadPromotionVideo } from './api';
import { shrink } from './SupplierTickets';

type Promotion = {
  id: string;
  name: string;
  kind: 'image' | 'video';
  seconds: number;
  image: string;
};
type Screen = {
  id: string;
  name: string;
  orders: boolean;
  last_seen_at: string | null;
  online: boolean;
};
const durations = [5, 8, 10, 15, 20, 30, 60];
const VIDEO_MB = 15;
// Opens the video here before sending it: how long it is, and one frame for the list.
async function readVideo(file: File) {
  if (file.size > VIDEO_MB * 1024 * 1024)
    throw new Error(
      `«${file.name}» pesa ${Math.ceil(file.size / 1024 / 1024)} MB y el máximo es ${VIDEO_MB} MB. Descárgalo más corto o en 1080p.`,
    );
  const video = document.createElement('video'),
    url = URL.createObjectURL(file);
  const until = (event: string) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(reject, 20_000);
      video.addEventListener(event, () => (clearTimeout(timer), resolve()), { once: true });
      video.addEventListener('error', () => (clearTimeout(timer), reject()), { once: true });
    });
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const opened = until('loadeddata');
    video.src = url;
    await opened.catch(() => {
      throw new Error(`No se pudo abrir «${file.name}». Descárgalo como video MP4.`);
    });
    if (video.duration > 60.5)
      throw new Error(`«${file.name}» dura más de un minuto. Usa un video más corto.`);
    const poster = await (async () => {
      const moved = until('seeked');
      video.currentTime = video.duration / 2;
      await moved;
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = Math.round((480 * video.videoHeight) / video.videoWidth);
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
      return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    })().catch(() => null);
    return { seconds: Math.min(60, Math.max(1, Math.round(video.duration))), poster };
  } finally {
    video.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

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
          const name = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
          if (file.type.startsWith('video/')) {
            const { seconds, poster } = await readVideo(file);
            await uploadPromotionVideo(branchId, name, seconds, file, poster);
          } else await uploadPromotion(branchId, name, await shrink(file, 1920, 0.92));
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
            <h2>Promociones de {branchName}</h2>
            <p>
              Pasan en este orden en las televisiones de la sucursal. Se ven mejor en horizontal, de
              1920 × 1080. También puedes agregar videos MP4 de hasta {VIDEO_MB} MB y un minuto;
              pasan sin sonido. Los cambios llegan solos.
            </p>
          </div>
          <input
            ref={picker}
            type="file"
            accept="image/*,video/mp4"
            multiple
            hidden
            aria-label="Elegir promociones"
            onChange={(e) => add(e.currentTarget)}
          />
          <button className="primary" disabled={!!busy} onClick={() => picker.current?.click()}>
            <ImagePlus size={17} />
            {busy.startsWith('Subiendo') ? busy : 'Agregar promociones'}
          </button>
        </div>
        {promotions.length ? (
          <ol className="promotion-list">
            {promotions.map((p, i) => (
              <li key={p.id} aria-label={p.name}>
                <span className="promotion-picture">
                  {p.kind === 'video' && <Film size={22} />}
                  <img
                    src={`${p.image}/small`}
                    alt=""
                    loading="lazy"
                    onError={(e) => (e.currentTarget.hidden = true)}
                  />
                </span>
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
                    {p.kind === 'video' ? (
                      <small>Video · {p.seconds} segundos</small>
                    ) : (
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
                    )}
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
