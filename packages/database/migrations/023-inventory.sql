-- Inventario: cada conteo fija la existencia de un producto en lo que se contó en ese momento.
-- La existencia actual es el último conteo menos lo vendido después de él (sin conteo, cuenta
-- desde 0 y puede quedar negativa). La tabla es la bitácora: solo se agregan renglones.
CREATE TABLE inventory_counts(
 branch_id uuid NOT NULL REFERENCES branches(id),
 id uuid NOT NULL,
 product_id uuid NOT NULL,
 user_id uuid NOT NULL REFERENCES users(id),
 -- Milésimas, como sale_items: 1000 es una pieza o un kilo.
 previous_milli bigint NOT NULL,
 counted_milli bigint NOT NULL CHECK(counted_milli>=0),
 occurred_at timestamptz NOT NULL,
 PRIMARY KEY(branch_id,id),
 FOREIGN KEY(branch_id,product_id) REFERENCES products(branch_id,id)
);
CREATE INDEX inventory_counts_product ON inventory_counts(branch_id,product_id,occurred_at DESC);
CREATE INDEX inventory_counts_time ON inventory_counts(branch_id,occurred_at);
-- Para sumar lo vendido de un producto desde su último conteo.
CREATE INDEX sale_items_product ON sale_items(branch_id,product_id);
ALTER TABLE inventory_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_counts FORCE ROW LEVEL SECURITY;
CREATE POLICY branch_isolation ON inventory_counts USING (branch_id=nullif(current_setting('app.branch_id',true),'')::uuid) WITH CHECK (branch_id=nullif(current_setting('app.branch_id',true),'')::uuid);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT ON inventory_counts TO shifttrack_app;
 END IF;
END $$;
