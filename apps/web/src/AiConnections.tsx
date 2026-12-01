import { useEffect, useState } from 'react';
import { Bot, Check, Copy, Unplug } from 'lucide-react';
import { request } from './api';

type Connection = {
  id: string;
  client_name: string;
  destination: string;
  user_name: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  active: boolean;
  all_branches: boolean;
};

const when = (value: string | null, zone: string) =>
  value
    ? new Intl.DateTimeFormat('es-MX', {
        timeZone: zone,
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value))
    : 'Todavía no';

// Configuración › Conexiones con IA: the address to give an assistant and who can read the branch.
export default function AiConnections({
  branchId,
  zone,
  online,
  isOwner,
  onError,
}: {
  branchId: string;
  zone: string;
  online: boolean;
  isOwner: boolean;
  onError: (e: unknown) => void;
}) {
  const [data, setData] = useState<{ mcp_url: string; connections: Connection[] } | null>(null),
    [copied, setCopied] = useState(false),
    [confirming, setConfirming] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [showOld, setShowOld] = useState(false);
  const load = () => request(`/ai-connections?branch_id=${branchId}`).then(setData).catch(onError);
  useEffect(() => {
    if (online) void load();
  }, [branchId, online]);
  const live = data?.connections.filter((c) => c.active) ?? [];
  const old = data?.connections.filter((c) => !c.active) ?? [];
  return (
    <section className="card ai-card">
      <div className="card-title">
        <h2>Conexiones con IA</h2>
        <p>
          Claude, ChatGPT u otra IA compatible con MCP pueden <strong>leer</strong> los reportes de
          esta sucursal. No pueden registrar, cambiar ni borrar nada, y cada consulta queda en
          Auditoría.
        </p>
      </div>
      {!online ? (
        <div className="notice">Conéctate a Internet para ver y administrar las conexiones.</div>
      ) : !data ? (
        <p className="ai-note">Cargando…</p>
      ) : (
        <>
          <div className="ai-address">
            <span>Dirección para conectar</span>
            <div>
              <code>{data.mcp_url}</code>
              <button
                className="secondary"
                onClick={() => {
                  navigator.clipboard
                    ?.writeText(data.mcp_url)
                    .then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    })
                    .catch(onError);
                }}
              >
                {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copiada' : 'Copiar'}
              </button>
            </div>
            <p className="ai-note">
              En tu IA agrega un <strong>conector personalizado</strong> con esta dirección. Se
              abrirá Mostrador para que inicies sesión, elijas la sucursal y autorices.
            </p>
          </div>
          {live.length ? (
            <ul className="ai-list">
              {live.map((c) => (
                <li key={c.id}>
                  <i>
                    <Bot size={17} />
                  </i>
                  <div>
                    <strong>{c.client_name}</strong>
                    {c.all_branches && <small>Puede consultar todas las sucursales</small>}
                    <small>
                      {isOwner ? `Autorizó ${c.user_name} · ` : ''}conectada{' '}
                      {when(c.created_at, zone)}
                    </small>
                    <small>Último uso: {when(c.last_used_at, zone)}</small>
                  </div>
                  {confirming === c.id ? (
                    <span className="ai-confirm">
                      <button
                        className="danger-link"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await request(`/ai-connections/${c.id}/revoke`, {});
                            setConfirming(null);
                            await load();
                          } catch (e) {
                            onError(e);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Sí, desconectar
                      </button>
                      <button className="text-button" onClick={() => setConfirming(null)}>
                        No
                      </button>
                    </span>
                  ) : (
                    <button className="secondary" onClick={() => setConfirming(c.id)}>
                      <Unplug size={15} /> Desconectar
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="ai-note">Ninguna IA tiene acceso a esta sucursal.</p>
          )}
          {old.length > 0 && (
            <>
              <button className="text-button" onClick={() => setShowOld(!showOld)}>
                {showOld ? 'Ocultar' : 'Ver'} conexiones anteriores ({old.length})
              </button>
              {showOld && (
                <ul className="ai-list ai-old">
                  {old.map((c) => (
                    <li key={c.id}>
                      <div>
                        <strong>{c.client_name}</strong>
                        <small>
                          {isOwner ? `${c.user_name} · ` : ''}conectada {when(c.created_at, zone)}
                          {' · '}
                          {c.revoked_at
                            ? `desconectada ${when(c.revoked_at, zone)}`
                            : 'sin acceso (cambió la cuenta o la contraseña)'}
                        </small>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
