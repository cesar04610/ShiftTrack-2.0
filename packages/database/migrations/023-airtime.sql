-- Recargas de tiempo aire y pagos de servicios cobrados en caja y enviados a un proveedor externo
-- (Sivetel, o el simulador de pruebas). Cada operación conserva su folio de ticket, su resultado
-- y cada intento con el proveedor; nada se borra.
CREATE TABLE airtime_operations(
 branch_id uuid NOT NULL REFERENCES branches(id),
 -- Lo genera el equipo antes de enviar: repetir la misma solicitud nunca cobra dos veces.
 id uuid NOT NULL,
 -- Folio consecutivo por sucursal, impreso en el ticket.
 folio bigint NOT NULL,
 user_id uuid NOT NULL REFERENCES users(id),
 register_number integer NOT NULL CHECK(register_number>0),
 clock_record_id uuid,
 kind text NOT NULL CHECK(kind IN ('topup','bill')),
 -- Proveedor que atendió la operación: 'simulated' no mueve dinero real.
 provider text NOT NULL,
 test_mode boolean NOT NULL,
 product_code text NOT NULL,
 product_name text NOT NULL,
 -- Número de teléfono (recarga) o referencia del recibo (servicio).
 account text NOT NULL,
 amount_cents bigint NOT NULL CHECK(amount_cents>0),
 -- Comisión cobrada al cliente por el servicio (0 en recargas).
 fee_cents bigint NOT NULL DEFAULT 0 CHECK(fee_cents>=0),
 total_cents bigint NOT NULL CHECK(total_cents=amount_cents+fee_cents),
 payment text NOT NULL CHECK(payment IN ('cash','card')),
 received_cents bigint NOT NULL CHECK(received_cents>=total_cents),
 change_cents bigint NOT NULL CHECK(change_cents=received_cents-total_cents),
 -- pending: enviada sin respuesta definitiva; se verifica con el proveedor antes de reintentar.
 status text NOT NULL CHECK(status IN ('pending','approved','rejected')),
 provider_reference text,
 authorization_code text,
 message text,
 attempts integer NOT NULL DEFAULT 0,
 -- Mientras un proceso habla con el proveedor, ningún otro reenvía ni consulta la misma operación.
 processing_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz,
 PRIMARY KEY(branch_id,id),
 UNIQUE(branch_id,folio)
);
CREATE INDEX airtime_operations_by_time ON airtime_operations(branch_id,created_at);
CREATE INDEX airtime_operations_by_user ON airtime_operations(branch_id,user_id,created_at);
CREATE INDEX airtime_operations_pending ON airtime_operations(branch_id,created_at) WHERE status='pending';
-- Último folio entregado en cada sucursal.
CREATE TABLE airtime_folios(
 branch_id uuid PRIMARY KEY REFERENCES branches(id),
 last_folio bigint NOT NULL DEFAULT 0
);
-- Cada llamada al proveedor (envío o consulta) con su resultado, para aclaraciones.
CREATE TABLE airtime_attempts(
 branch_id uuid NOT NULL REFERENCES branches(id),
 operation_id uuid NOT NULL,
 attempt integer NOT NULL CHECK(attempt>0),
 action text NOT NULL CHECK(action IN ('send','status')),
 outcome text NOT NULL CHECK(outcome IN ('approved','rejected','unknown','not_sent','not_found')),
 code text,
 message text,
 started_at timestamptz NOT NULL,
 finished_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(branch_id,operation_id,attempt),
 FOREIGN KEY(branch_id,operation_id) REFERENCES airtime_operations(branch_id,id)
);
DO $$ DECLARE t text; BEGIN
 FOR t IN SELECT unnest(ARRAY['airtime_operations','airtime_folios','airtime_attempts']) LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY branch_isolation ON %I USING (branch_id = nullif(current_setting(''app.branch_id'',true),'''')::uuid) WITH CHECK (branch_id = nullif(current_setting(''app.branch_id'',true),'''')::uuid)',t);
 END LOOP;
END $$;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT,UPDATE ON airtime_operations,airtime_folios,airtime_attempts TO shifttrack_app;
 END IF;
END $$;
