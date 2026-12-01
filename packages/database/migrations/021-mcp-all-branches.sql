-- El dueño autoriza una sola conexión de IA para todas las sucursales activas: en ella branch_id
-- queda vacío y la IA indica la sucursal en cada consulta. Las conexiones existentes no cambian.
ALTER TABLE oauth_grants ALTER COLUMN branch_id DROP NOT NULL;
