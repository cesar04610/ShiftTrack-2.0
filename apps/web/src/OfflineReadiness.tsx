import { useEffect, useState } from 'react';
import { db, offlineReadiness } from './offline';

type Readiness = Awaited<ReturnType<typeof offlineReadiness>>;
type Person = { id: string; name: string; active: boolean; auth_version?: number };

// Who can open and sell on this computer without Internet, before the day it is needed.
export default function OfflineReadiness({
  branchId,
  users,
}: {
  branchId: string;
  users: Person[];
}) {
  const [state, setState] = useState<Readiness | null>(null);
  useEffect(() => {
    let current = true;
    offlineReadiness(branchId).then((r) => current && setState(r));
    return () => {
      current = false;
    };
  }, [branchId]);
  if (!state) return <p>Revisando esta computadora…</p>;
  const status = (person: Person) => {
    const saved = state.people.find((p) => p.user_id === person.id);
    if (!saved?.ready) return 'Falta: debe entrar una vez con Internet y elegir caja';
    if (person.auth_version != null && person.auth_version !== saved.auth_version)
      return 'Falta: su contraseña cambió; debe entrar otra vez con Internet';
    return null;
  };
  const checks: [string, string | null, string][] = [
    [
      'Programa guardado',
      state.app ? null : 'Falta: cierra Mostrador y vuelve a abrirlo con Internet',
      'Listo',
    ],
    [
      'Catálogo de productos',
      state.products ? null : 'Falta: importa el catálogo o espera a que se descargue',
      `Listo · ${state.products} productos`,
    ],
    [
      'Datos protegidos por el navegador',
      state.protected ? null : 'Recomendado: instala Mostrador como aplicación',
      'Listo',
    ],
    ...users
      .filter((u) => u.active)
      .map((u): [string, string | null, string] => [u.name, status(u), 'Puede entrar']),
  ];
  return (
    <>
      <p>
        Cada persona debe entrar una vez con Internet en cada computadora que use, y otra vez si
        cambia su contraseña. Esta lista es solo de esta computadora.
      </p>
      <ul className="ready-list" aria-label="Equipo listo para vender sin Internet">
        {checks.map(([name, missing, ok], i) => (
          <li key={i}>
            <strong>{name}</strong>
            <span className={missing ? 'missing' : 'ok'}>{missing || ok}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
// On the sign-in screen: how many people can enter here without Internet.
export function ReadyLine() {
  const [people, setPeople] = useState(0);
  useEffect(() => {
    let current = true;
    db.users
      .toArray()
      .then((list) => current && setPeople(new Set(list.map((p) => p.user.id)).size))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  if (!people) return null;
  return (
    <p className="ready-line">
      {people === 1
        ? '1 persona puede entrar aquí sin Internet'
        : `${people} personas pueden entrar aquí sin Internet`}
    </p>
  );
}
