# Reglas funcionales

La aplicación gestiona sucursales, empleados, cajas, asistencia, cortes, proveedores, tareas, horarios, reportes y alertas. Las reglas operativas actuales están en el [README](../README.md); el despliegue se describe en [Railway](railway.md).

Cada sucursal configura sus cajas y la caja de proveedores. Una caja no puede estar ocupada por dos sesiones online. Administradores y superadministradores pueden entrar sin caja; los pagos de proveedores requieren seleccionar la caja configurada. La baja de sucursal y de empleado conserva el historial.

El inicio de sesión online registra asistencia para empleados y administradores con sucursal. La sesión online vence a las nueve horas. La autorización offline nueva se prepara por empleado y equipo y no vence por tiempo. Sin conexión no puede comprobarse la ocupación de caja; los pendientes se sincronizan cuando se recupera la conexión.

La entrada determina el turno del corte: mañana de 05:00 a antes de 15:00; tarde de 15:00 a antes de 05:00 del día siguiente. Las entradas anteriores a las 05:00 corresponden a la tarde del día anterior.

Las fotografías de evidencia se eliminan automáticamente tras 30 días. La importación de proveedores desde Excel está disponible en Caja proveedores.

Ventas es un punto de venta de respaldo para cuando SICAR falla. El administrador importa en Productos el catálogo que exporta SICAR (`.xls`); de él solo se toman clave, clave alterna, descripción, precio 1 con impuestos y granel. El cajero vende escaneando o buscando, con las teclas de SICAR, y cobra en efectivo o tarjeta. Un producto ausente del catálogo o sin precio no se vende. Las ventas funcionan sin conexión y son informativas: el corte se sigue capturando en Mi corte con las cantidades reales, y solo el corte mueve Caja general.

Inventario lleva la existencia de cada producto del catálogo por sucursal. Un empleado escanea (con la cámara del teléfono o un escáner) o busca un producto, ve su existencia y captura lo que contó; la existencia queda en esa cantidad y las ventas posteriores la reducen. Sin conteo, la existencia parte de 0 y puede quedar negativa. Cada conteo queda en una bitácora (persona, fecha y hora, producto, existencia anterior y contada) que solo ven los administradores. Contar requiere conexión.

En la caja de proveedores, después de registrar un pago se puede, de forma opcional, tomar la foto del ticket y capturarlo producto por producto (escaneando cada producto y escribiendo sus piezas). La suma a precio de compra del catálogo de SICAR se compara con el importe pagado: si cuadra (diferencia de hasta 50 centavos) el ticket queda marcado como capturado correctamente; si no, se puede guardar marcado como «no cuadra». Las piezas capturadas entran al inventario y a su bitácora. Cada ticket se captura una vez; foto y captura requieren conexión.

El administrador y el superadministrador pueden corregir un corte guardado (caja, ventas, tarjeta, efectivo contado y nota) con un motivo obligatorio. Se conserva cada corrección con los valores anteriores y nuevos, Caja general recibe solo la diferencia como movimiento aparte y todos los superadministradores reciben la notificación «Corte corregido».

Métricas compara ventas (de los cortes) y compras a proveedores (con la misma definición neta de Reportes), y por proveedor el gasto, su frecuencia, el ticket promedio y quién dejó de venir, y por empleado la puntualidad, las horas, las tareas cumplidas, la precisión de cortes y la venta por hora contra su mismo turno, y el resultado de caja (ventas menos compras y gastos extraordinarios de Caja general), y los faltantes y sobrantes de cortes y cierres de proveedores por persona, caja y turno, y, solo para el superadministrador, la comparación de todas las sucursales activas y la tendencia de alertas, contra el periodo anterior de igual duración. Es solo consulta, para administradores y con conexión.
