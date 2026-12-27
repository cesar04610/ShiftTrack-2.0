-- Índices para Métricas, Reportes y la actualización de pantalla: buscan por sucursal y fecha en
-- lugar de recorrer la tabla completa. No cambian datos.
CREATE INDEX cuts_by_day ON cuts(branch_id,business_date);
CREATE INDEX tickets_by_time ON tickets(branch_id,occurred_at);
-- Última visita de cada proveedor.
CREATE INDEX tickets_by_supplier ON tickets(branch_id,supplier_id,occurred_at DESC);
CREATE INDEX supplier_corrections_ticket ON supplier_corrections(branch_id,ticket_id);
CREATE INDEX clock_records_by_user ON clock_records(branch_id,user_id,clock_in);
CREATE INDEX schedules_by_day ON schedules(branch_id,business_date);
CREATE INDEX tasks_by_day ON tasks(branch_id,due_date);
CREATE INDEX treasury_entries_by_time ON treasury_entries(branch_id,occurred_at);
CREATE INDEX audit_events_by_time ON audit_events(branch_id,received_at);
