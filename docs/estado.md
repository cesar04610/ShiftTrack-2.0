# Estado y limitaciones

Mostrador 2.0 incluye usuarios por sucursal, cajas, cortes, proveedores, importación de proveedores desde Excel, ventas de respaldo con catálogo importado de SICAR, asistencia, horarios, tareas, reportes, métricas de ventas, compras, proveedores, empleados, rentabilidad, control de efectivo, comparación entre sucursales y tendencia de alertas, alertas y operación offline. Consulta las reglas en el [README](../README.md).

Las sesiones online vencen a las nueve horas. Las concesiones offline nuevas no vencen por tiempo. La exclusividad de caja solo puede comprobarse con conexión. Los pendientes y conflictos se conservan para revisión; la descarga de pendientes no incluye fotografías.

La venta en teléfono con cámara (diciembre 2026) se probó en un Pixel 7 emulado con una cámara simulada que muestra un código EAN-13, no en un teléfono físico; falta confirmarla con productos reales, distintas luces y un iPhone.

Inventario (diciembre 2026) se probó igual: teléfono emulado con cámara simulada y computadora en Chromium. Contar requiere conexión; no hay conteo sin Internet.

Foto y captura de tickets de proveedores (diciembre 2026) se probó en Chromium de computadora con un escáner simulado (código y Enter) y en ancho de teléfono. Producto nuevo, precios editables y ganancia % se probaron igual (servidor, navegador y capturas en ancho de teléfono). La ganancia se interpreta sobre el precio de compra ($50 al 20 % = $60), no como margen sobre la venta ($62.50); confirmar con Cesar. Una importación de SICAR posterior retira los productos dados de alta solo en Mostrador y regresa los precios del archivo. Pendiente de confirmar con Cesar: si PRECIO COMPRA de SICAR trae o no impuestos (hoy se usa tal cual) y qué hacer con productos cuyo precio de compra es por caja y no por pieza (por ejemplo «Tamix Picositas» tiene compra $52.06 y venta $4.00).

Las ventas de respaldo (migración 018) cubren la venta en caja cuando SICAR falla: no llevan inventario, no imprimen ticket, no permiten cancelar una venta cobrada y no aparecen todavía en Reportes ni en su Excel; se consultan por día en Productos. La lectura del `.xls` se verificó contra una exportación real de SICAR de 3,996 artículos; si SICAR cambia el formato de su exportación, la importación lo rechaza con un mensaje y hay que ajustar `apps/api/src/sales.ts`. Las tasas de IVA (16%) e IEPS (8%) son fijas: un artículo con otra tasa de IEPS queda con el precio que da el 8% y aparece en la vista previa si no cierra en .00 o .50.

Métricas cubre ventas, compras, proveedores, empleados, rentabilidad, control de efectivo, comparación entre sucursales y tendencia de alertas (`GET /api/v1/metrics` y, para el superadministrador, `GET /api/v1/metrics/branches` y `GET /api/v1/metrics/alerts`; sin migraciones). No hay métricas de productos ni de hora pico: el detalle por producto y hora solo existe en las ventas de respaldo, y SICAR no envía costos. No tiene descarga de Excel.

La corrección de cortes (migración 022) la hacen el administrador y el superadministrador desde Cortes, con conexión y motivo obligatorio: guarda cada corrección con los valores anteriores y nuevos en `cut_edits`, deja el movimiento original en Caja general y agrega otro por la diferencia (`cut_edit`), y avisa a los superadministradores en Notificaciones (`cut_edited`). No permite cambiar empleado, fecha ni turno, ni eliminar un corte.

Las conexiones con IA por MCP (migraciones 020 y 021) son de solo lectura: la de un administrador lee su sucursal y la del dueño, la sucursal que se indique en cada consulta. Se probaron con el cliente MCP oficial (registro, OAuth con PKCE, consultas y renovación), no todavía con Claude, ChatGPT o Meta Muse reales sobre el dominio de Railway. No se admiten documentos de metadatos de cliente (CIMD): las aplicaciones se registran de forma dinámica. ChatGPT puede pedir un plan que admita conectores personalizados, y la app de consumo de Meta Muse no documenta todavía cómo agregar un servidor MCP propio.

Las fotografías confirmadas se eliminan automáticamente después de 30 días. Deben verificarse los respaldos de PostgreSQL y del volumen y ensayarse su restauración antes de depender de ellos. La pérdida del dispositivo o del perfil del navegador puede hacer perder datos offline pendientes.

El worker completa las tareas por caja y turno de quien está trabajando y evalúa alertas; no envía correos. La aceptación operativa, la recuperación de dispositivos y las pruebas de restauración deben verificarse antes de dar por completo el piloto. No asumir el estado actual de producción a partir de resultados históricos de pruebas o despliegues.

Para verificar el código local, ejecutar `npm test`, `npm run build:local` y `bash scripts/ci-e2e.sh` con PostgreSQL local y las dependencias instaladas. El flujo CI está definido en `.github/workflows/checks.yml`.
