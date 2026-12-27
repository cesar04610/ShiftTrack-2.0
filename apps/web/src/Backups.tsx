import { useEffect, useState } from 'react';
import { Check, CloudUpload, ExternalLink, TriangleAlert, Unplug } from 'lucide-react';
import { request } from './api';

type Run = {
  id: string;
  kind: 'manual' | 'scheduled';
  status: 'running' | 'ok' | 'failed';
  started_at: string;
  finished_at: string | null;
  file_name: string | null;
  size_bytes: string | null;
  error_message: string | null;
  photos_status: 'running' | 'ok' | 'failed' | null;
  photos_total: number | null;
  photos_error: string | null;
};
type State = {
  missing: string[];
  redirect_uri: string;
  connected: boolean;
  google_account: string | null;
  folder_url: string | null;
  frequency: string;
  keep: number;
  next_at: string | null;
  last_ok_at: string | null;
  runs: Run[];
};
const frequencies = [
  ['weekly', 'Cada semana'],
  ['biweekly', 'Cada 15 días'],
  ['monthly', 'Cada mes'],
  ['off', 'Apagados'],
];
const size = (bytes: string | null) => {
  const kb = Number(bytes) / 1024;
  return kb < 1024 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`;
};

// Configuración › Respaldos en Google Drive. Only the owner: one backup covers every branch.
export default function Backups({
  zone,
  online,
  onError,
}: {
  zone: string;
  online: boolean;
  onError: (e: unknown) => void;
}) {
  const [data, setData] = useState<State | null>(null),
    [busy, setBusy] = useState(false),
    [confirming, setConfirming] = useState(false);
  const when = (value: string) =>
    new Intl.DateTimeFormat('es-MX', {
      timeZone: zone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  const load = () => request('/backups').then(setData);
  useEffect(() => {
    if (online) load().catch(onError);
  }, [online]);
  const running = data?.runs[0]?.status === 'running' || data?.runs[0]?.photos_status === 'running';
  // While a backup runs, and when coming back from Google's tab, the card updates by itself.
  useEffect(() => {
    if (!running || !online) return;
    const timer = setInterval(() => void load().catch(() => {}), 3000);
    return () => clearInterval(timer);
  }, [running, online]);
  useEffect(() => {
    if (!online) return;
    const back = () => {
      if (document.visibilityState === 'visible') void load().catch(() => {});
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
    };
  }, [online]);
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    try {
      await work();
      await load();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  function connect() {
    // Opened before waiting for the server, or the browser would block it. Leaving this tab
    // would close Mostrador's session.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    void act(async () => {
      try {
        const { url } = await request('/backups/google/start', {});
        if (!tab)
          throw new Error('Permite las ventanas emergentes de Mostrador e intenta de nuevo.');
        tab.location.href = url;
      } catch (e) {
        tab?.close();
        throw e;
      }
    });
  }
  const last = data?.runs[0];
  return (
    <section className="card ai-card">
      <div className="card-title">
        <h2>Respaldos en Google Drive</h2>
        <p>
          Una copia cifrada de los datos de <strong>todas las sucursales</strong> y las fotos de
          productos. No incluye las fotos de tareas ni de tickets.
        </p>
      </div>
      {!online ? (
        <div className="notice">Conéctate a Internet para ver y administrar los respaldos.</div>
      ) : !data ? (
        <p className="ai-note">Cargando…</p>
      ) : (
        <>
          {data.missing.length > 0 && (
            <div className="ai-address">
              <span>Falta configurar el servidor</span>
              <p className="ai-note">
                Agrega en Railway, en el servicio de la aplicación:{' '}
                {data.missing.map((name) => (
                  <code key={name}>{name} </code>
                ))}
              </p>
              <p className="ai-note">Dirección de redireccionamiento para Google:</p>
              <code>{data.redirect_uri}</code>
            </div>
          )}
          {last?.status === 'failed' && (
            <div className="notice" role="alert">
              <TriangleAlert size={16} /> El último intento falló: {last.error_message}
            </div>
          )}
          {last?.photos_status === 'failed' && (
            <div className="notice" role="alert">
              <TriangleAlert size={16} /> Los datos sí se respaldaron, pero faltan fotos de
              productos: {last.photos_error} Se intentará de nuevo en una hora.
            </div>
          )}
          {data.connected ? (
            <>
              <ul className="ai-list">
                <li>
                  <i>
                    <CloudUpload size={17} />
                  </i>
                  <div>
                    <strong>{data.google_account || 'Google Drive conectado'}</strong>
                    <small>
                      Último respaldo: {data.last_ok_at ? when(data.last_ok_at) : 'todavía no'}
                    </small>
                    <small>
                      {running
                        ? last?.photos_status === 'running'
                          ? 'Guardando las fotos de productos…'
                          : 'Haciendo un respaldo…'
                        : data.next_at
                          ? `Siguiente: ${+new Date(data.next_at) <= Date.now() ? 'en unos minutos' : when(data.next_at)}`
                          : 'Respaldos automáticos apagados'}
                    </small>
                  </div>
                  {confirming ? (
                    <span className="ai-confirm">
                      <button
                        className="danger-link"
                        disabled={busy}
                        onClick={() =>
                          act(async () => {
                            await request('/backups/google/disconnect', {});
                            setConfirming(false);
                          })
                        }
                      >
                        Sí, desconectar
                      </button>
                      <button className="text-button" onClick={() => setConfirming(false)}>
                        No
                      </button>
                    </span>
                  ) : (
                    <button className="secondary" onClick={() => setConfirming(true)}>
                      <Unplug size={15} /> Desconectar
                    </button>
                  )}
                </li>
              </ul>
              <div className="backup-actions">
                <label>
                  Frecuencia
                  <select
                    value={data.frequency}
                    disabled={busy}
                    onChange={(e) => {
                      const frequency = e.target.value;
                      void act(() => request('/backups/settings', { frequency }));
                    }}
                  >
                    {frequencies.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="primary"
                  disabled={busy || running || data.missing.length > 0}
                  onClick={() => act(() => request('/backups/run', {}))}
                >
                  {running ? 'Respaldando…' : 'Respaldar ahora'}
                </button>
                {data.folder_url && (
                  <a href={data.folder_url} target="_blank" rel="noreferrer">
                    Abrir carpeta <ExternalLink size={13} />
                  </a>
                )}
              </div>
              <p className="ai-note">
                Se conservan los últimos {data.keep}; los anteriores pasan a la papelera de Drive.
                Guarda la clave de cifrado fuera de Drive: sin ella no se puede recuperar ningún
                respaldo.
              </p>
            </>
          ) : (
            <p className="ai-note">
              Mostrador solo podrá ver los archivos que él mismo cree en tu Drive.
            </p>
          )}
          {(!data.connected || last?.status === 'failed') && (
            <button
              className={data.connected ? 'secondary' : 'primary'}
              disabled={busy || data.missing.length > 0}
              onClick={connect}
            >
              {data.connected ? 'Volver a conectar Google Drive' : 'Conectar Google Drive'}
            </button>
          )}
          {data.runs.some((r) => r.status !== 'running') && (
            <ul className="ai-list ai-old" aria-label="Respaldos recientes">
              {data.runs
                .filter((r) => r.status !== 'running')
                .map((r) => (
                  <li key={r.id}>
                    <div>
                      <strong>
                        {r.status === 'ok' ? <Check size={13} /> : <TriangleAlert size={13} />}{' '}
                        {r.status === 'ok' ? r.file_name : r.error_message}
                      </strong>
                      <small>
                        {when(r.started_at)} · {r.kind === 'manual' ? 'manual' : 'automático'}
                        {r.size_bytes && ` · ${size(r.size_bytes)}`}
                        {!!r.photos_total &&
                          ` · ${r.photos_total} ${r.photos_total === 1 ? 'foto' : 'fotos'} de productos`}
                      </small>
                    </div>
                  </li>
                ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
