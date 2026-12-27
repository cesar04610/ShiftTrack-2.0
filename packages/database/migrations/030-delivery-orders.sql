-- Pedidos a domicilio: el cliente pide desde su teléfono y la tienda lo prepara, lo entrega y lo cobra.
-- La configuración se busca por la dirección pública (slug) antes de conocer la sucursal; por eso, como
-- branches, no lleva RLS y el código filtra siempre por sucursal. No guarda datos de clientes.
CREATE TABLE delivery_settings(
 branch_id uuid PRIMARY KEY REFERENCES branches(id),
 enabled boolean NOT NULL DEFAULT false,
 -- Pausa temporal que puede poner cualquier persona de la tienda (por ejemplo, sin repartidor).
 paused boolean NOT NULL DEFAULT false,
 slug text NOT NULL UNIQUE CHECK(slug ~ '^[a-z0-9-]{3,40}$'),
 phone text NOT NULL DEFAULT '',
 -- [{"name":"Centro","fee_cents":2000}]
 colonies jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(colonies)='array'),
 min_order_cents bigint NOT NULL DEFAULT 0 CHECK(min_order_cents>=0),
 opens time NOT NULL DEFAULT '09:00',
 closes time NOT NULL DEFAULT '21:00',
 -- 0 es domingo.
 weekdays smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
 card boolean NOT NULL DEFAULT false,
 excluded_words text NOT NULL DEFAULT '',
 privacy_notice text NOT NULL DEFAULT '',
 next_number integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by uuid REFERENCES users(id),
 CHECK(opens<closes)
);
CREATE TABLE delivery_orders(
 branch_id uuid NOT NULL REFERENCES branches(id),
 id uuid NOT NULL,
 number integer NOT NULL,
 -- SHA-256 del token que solo tiene el teléfono del cliente; también evita guardar dos veces un reenvío.
 token_hash text NOT NULL,
 -- Va en el QR del repartidor; deja de servir cuando el pedido se cierra.
 courier_token text NOT NULL,
 status text NOT NULL DEFAULT 'new' CHECK(status IN ('new','preparing','ready','on_way','outside','delivered','rejected','cancelled','failed')),
 -- La tienda cambió el pedido y falta que el cliente lo acepte.
 needs_approval boolean NOT NULL DEFAULT false,
 customer_name text NOT NULL,
 phone text NOT NULL,
 colony text NOT NULL,
 street text NOT NULL,
 house_number text NOT NULL,
 reference text NOT NULL DEFAULT '',
 note text NOT NULL DEFAULT '',
 payment text NOT NULL CHECK(payment IN ('cash','card')),
 pays_with_cents bigint CHECK(pays_with_cents>=0),
 fee_cents bigint NOT NULL CHECK(fee_cents>=0),
 total_cents bigint NOT NULL CHECK(total_cents>=0),
 -- Venta que se registró al recibir el dinero.
 sale_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(branch_id,id),
 UNIQUE(branch_id,number),
 UNIQUE(branch_id,token_hash),
 UNIQUE(branch_id,courier_token),
 FOREIGN KEY(branch_id,sale_id) REFERENCES sales(branch_id,id)
);
CREATE INDEX delivery_orders_recent ON delivery_orders(branch_id,created_at DESC);
CREATE INDEX delivery_orders_phone ON delivery_orders(branch_id,phone);
-- Un renglón que ya no hay queda en cantidad 0: no se borra, para saber qué se pidió.
CREATE TABLE delivery_order_items(
 branch_id uuid NOT NULL REFERENCES branches(id),
 order_id uuid NOT NULL,
 line integer NOT NULL,
 product_id uuid NOT NULL,
 clave text NOT NULL,
 description text NOT NULL,
 bulk boolean NOT NULL,
 requested_milli bigint NOT NULL CHECK(requested_milli>=0),
 quantity_milli bigint NOT NULL CHECK(quantity_milli>=0),
 unit_price_cents bigint NOT NULL CHECK(unit_price_cents>0),
 total_cents bigint NOT NULL CHECK(total_cents>=0),
 PRIMARY KEY(branch_id,order_id,line),
 UNIQUE(branch_id,order_id,product_id),
 FOREIGN KEY(branch_id,order_id) REFERENCES delivery_orders(branch_id,id),
 FOREIGN KEY(branch_id,product_id) REFERENCES products(branch_id,id)
);
CREATE INDEX delivery_order_items_product ON delivery_order_items(branch_id,product_id);
-- Bitácora del pedido: quién hizo qué. Solo se agregan renglones.
CREATE TABLE delivery_order_events(
 branch_id uuid NOT NULL REFERENCES branches(id),
 id bigint GENERATED ALWAYS AS IDENTITY,
 order_id uuid NOT NULL,
 kind text NOT NULL,
 actor text NOT NULL CHECK(actor IN ('customer','store','courier')),
 user_id uuid REFERENCES users(id),
 note text NOT NULL DEFAULT '',
 occurred_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(branch_id,id),
 FOREIGN KEY(branch_id,order_id) REFERENCES delivery_orders(branch_id,id)
);
CREATE INDEX delivery_order_events_order ON delivery_order_events(branch_id,order_id);
CREATE TABLE delivery_blocked_phones(
 branch_id uuid NOT NULL REFERENCES branches(id),
 phone text NOT NULL,
 blocked boolean NOT NULL DEFAULT true,
 user_id uuid REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(branch_id,phone)
);
-- El envío se cobra con la venta, pero no es un producto del catálogo.
ALTER TABLE sales ADD COLUMN delivery_fee_cents bigint NOT NULL DEFAULT 0 CHECK(delivery_fee_cents>=0);
-- Existencias traídas de SICAR junto con el catálogo: se guardan como conteos con este origen.
ALTER TABLE inventory_counts ADD COLUMN source text NOT NULL DEFAULT 'count' CHECK(source IN ('count','sicar'));
DO $$ DECLARE t text; BEGIN
 FOR t IN SELECT unnest(ARRAY['delivery_orders','delivery_order_items','delivery_order_events','delivery_blocked_phones']) LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY branch_isolation ON %I USING (branch_id=nullif(current_setting(''app.branch_id'',true),'''')::uuid) WITH CHECK (branch_id=nullif(current_setting(''app.branch_id'',true),'''')::uuid)',t);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT,UPDATE ON delivery_settings,delivery_orders,delivery_order_items,delivery_order_events,delivery_blocked_phones TO shifttrack_app;
 END IF;
END $$;
