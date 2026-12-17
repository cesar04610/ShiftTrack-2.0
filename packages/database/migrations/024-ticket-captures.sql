-- Precio de compra del catálogo de SICAR (columna PRECIO COMPRA), en milésimas de peso porque
-- SICAR lo guarda con tres decimales. 0 cuando no viene o el catálogo aún no se reimporta.
ALTER TABLE products ADD COLUMN cost_mills bigint NOT NULL DEFAULT 0 CHECK(cost_mills>=0);
-- Captura de un ticket de proveedor producto por producto. Se guarda una sola vez por ticket; sus
-- piezas entran al inventario (mientras el ticket no se anule) y la suma a precio de compra se
-- compara con el importe pagado.
CREATE TABLE ticket_captures(
 branch_id uuid NOT NULL REFERENCES branches(id),
 ticket_id uuid NOT NULL,
 user_id uuid NOT NULL REFERENCES users(id),
 ticket_cents bigint NOT NULL,
 captured_cents bigint NOT NULL,
 matched boolean NOT NULL,
 occurred_at timestamptz NOT NULL,
 PRIMARY KEY(branch_id,ticket_id),
 FOREIGN KEY(branch_id,ticket_id) REFERENCES tickets(branch_id,id)
);
CREATE TABLE ticket_capture_items(
 branch_id uuid NOT NULL REFERENCES branches(id),
 ticket_id uuid NOT NULL,
 line integer NOT NULL CHECK(line>0),
 product_id uuid NOT NULL,
 clave text NOT NULL,
 description text NOT NULL,
 -- Milésimas: 1000 es una pieza o un kilo.
 quantity_milli bigint NOT NULL CHECK(quantity_milli>0),
 cost_mills bigint NOT NULL CHECK(cost_mills>=0),
 price_cents bigint NOT NULL,
 PRIMARY KEY(branch_id,ticket_id,line),
 FOREIGN KEY(branch_id,ticket_id) REFERENCES ticket_captures(branch_id,ticket_id),
 FOREIGN KEY(branch_id,product_id) REFERENCES products(branch_id,id)
);
CREATE INDEX ticket_capture_items_product ON ticket_capture_items(branch_id,product_id);
CREATE INDEX ticket_captures_time ON ticket_captures(branch_id,occurred_at);
-- Las fotos de tickets usan el mismo almacenamiento y la misma caducidad que las de tareas.
ALTER TABLE media_objects ALTER COLUMN task_id DROP NOT NULL;
ALTER TABLE media_objects ADD COLUMN ticket_id uuid;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_owner CHECK((task_id IS NULL) <> (ticket_id IS NULL));
CREATE UNIQUE INDEX media_objects_ticket ON media_objects(branch_id,ticket_id) WHERE ticket_id IS NOT NULL AND deleted_at IS NULL;
DO $$ DECLARE t text; BEGIN
 FOR t IN SELECT unnest(ARRAY['ticket_captures','ticket_capture_items']) LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY branch_isolation ON %I USING (branch_id = nullif(current_setting(''app.branch_id'',true),'''')::uuid) WITH CHECK (branch_id = nullif(current_setting(''app.branch_id'',true),'''')::uuid)',t);
 END LOOP;
END $$;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT ON ticket_captures,ticket_capture_items TO shifttrack_app;
 END IF;
END $$;
