-- Pago en línea con tarjeta (Clip). El dinero llega a la cuenta del dueño, nunca a una caja.
ALTER TABLE delivery_settings ADD COLUMN online boolean NOT NULL DEFAULT false;
-- En el pedido: cómo dijo el cliente que paga y, ya cobrado, cómo pagó. En la venta: «online» no
-- cuenta para el efectivo ni para los vouchers de la caja que la registró.
ALTER TABLE delivery_orders DROP CONSTRAINT delivery_orders_payment_check;
ALTER TABLE delivery_orders ADD CONSTRAINT delivery_orders_payment_check CHECK(payment IN ('cash','card','online'));
ALTER TABLE sales DROP CONSTRAINT sales_payment_check;
ALTER TABLE sales ADD CONSTRAINT sales_payment_check CHECK(payment IN ('cash','card','online'));
-- Lo que Clip confirmó como pagado y lo que el administrador anotó como devuelto.
ALTER TABLE delivery_orders
  ADD COLUMN paid_cents bigint NOT NULL DEFAULT 0 CHECK(paid_cents>=0),
  ADD COLUMN refunded_cents bigint NOT NULL DEFAULT 0 CHECK(refunded_cents>=0),
  ADD CONSTRAINT delivery_orders_refund CHECK(refunded_cents<=paid_cents);
-- Cada vez que el cliente abre la página de Clip para pagar un pedido. No guarda datos de la tarjeta.
CREATE TABLE delivery_payments(
 branch_id uuid NOT NULL REFERENCES branches(id),
 id uuid NOT NULL,
 order_id uuid NOT NULL,
 checkout_id text NOT NULL,
 url text NOT NULL,
 amount_cents bigint NOT NULL CHECK(amount_cents>0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','closed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz,
 PRIMARY KEY(branch_id,id),
 UNIQUE(branch_id,checkout_id),
 FOREIGN KEY(branch_id,order_id) REFERENCES delivery_orders(branch_id,id)
);
CREATE INDEX delivery_payments_order ON delivery_payments(branch_id,order_id);
CREATE INDEX delivery_payments_pending ON delivery_payments(branch_id) WHERE status='pending';
ALTER TABLE delivery_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY branch_isolation ON delivery_payments USING (branch_id=nullif(current_setting('app.branch_id',true),'')::uuid) WITH CHECK (branch_id=nullif(current_setting('app.branch_id',true),'')::uuid);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT,UPDATE ON delivery_payments TO shifttrack_app;
 END IF;
END $$;
