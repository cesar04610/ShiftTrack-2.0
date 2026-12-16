# Diseño técnico

Mostrador 2.0 es una PWA React/TypeScript con API Node.js/Express y PostgreSQL en Railway. La API y el frontend comparten imagen; las fotografías se almacenan en un volumen privado. El worker separado completa las tareas por caja y turno de quien está trabajando y evalúa alertas.

La API autentica con sesiones propias y contraseñas Argon2. PostgreSQL aplica aislamiento por sucursal y el rol `shifttrack_app` opera sin propiedad de tablas ni bypass de RLS. Las sesiones online vencen a las nueve horas.

IndexedDB conserva datos y operaciones offline, incluidas fotografías pendientes. Las operaciones se firman por usuario y equipo y se sincronizan al recuperar conexión. Los conflictos y pendientes se conservan para revisión. El catálogo de productos se guarda completo en IndexedDB por sucursal y se vuelve a descargar solo cuando cambia su versión; cada venta es un comando `sale.create` que lleva sus renglones (producto, cantidad en milésimas y precio cobrado) y, una vez confirmada, se quita de la cola local. El archivo `.xls` de SICAR se lee en el servidor con un lector propio y acotado (`apps/api/src/xls.ts`), sin dependencias nuevas. La descarga de pendientes no incluye fotografías ni claves privadas.

Las recargas y pagos de servicios (`apps/api/src/airtime/`) usan un adaptador intercambiable (`provider.ts`): `simulated.ts` para pruebas y `sivetel.ts` para la API REST de Sivetel, elegido con `AIRTIME_PROVIDER`. No pasan por la cola offline: son solicitudes en línea idempotentes por identificador generado en el equipo. La operación se guarda con su folio antes de llamar al proveedor; un arrendamiento corto (`processing_until`) evita que dos procesos la envíen a la vez, y el worker verifica las pendientes. Las credenciales del proveedor solo se leen de variables de entorno.

Las fotografías confirmadas se eliminan automáticamente después de 30 días. El volumen persistente no sustituye un respaldo. Consultar [Railway](railway.md) para configuración y migraciones y [estado](estado.md) para limitaciones.
