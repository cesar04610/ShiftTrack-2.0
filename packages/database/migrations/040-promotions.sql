-- Imágenes y videos de promociones que pasan en las televisiones de cada sucursal. El archivo está en el
-- volumen, en media/promotions/<sucursal>.
CREATE TABLE promotions(
 branch_id uuid NOT NULL REFERENCES branches(id),
 id uuid NOT NULL,
 name text NOT NULL,
 kind text NOT NULL DEFAULT 'image' CHECK(kind IN ('image','video')),
 -- En un video, lo que dura.
 seconds integer NOT NULL DEFAULT 10 CHECK(seconds BETWEEN 3 AND 300),
 position integer NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(branch_id,id)
);
-- Televisiones vinculadas. Solo se guarda el SHA-256 de la llave que conserva cada una.
CREATE TABLE promotion_screens(
 branch_id uuid NOT NULL REFERENCES branches(id),
 id uuid NOT NULL,
 name text NOT NULL,
 token_hash text NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 last_seen_at timestamptz,
 -- Si avisa de los pedidos en línea nuevos, y cuándo se pidió probar el aviso.
 orders boolean NOT NULL DEFAULT true,
 test_at timestamptz,
 PRIMARY KEY(branch_id,id),
 UNIQUE(branch_id,token_hash)
);
-- El código que muestra una televisión mientras nadie la vincula. Es global: todavía no tiene sucursal.
CREATE TABLE promotion_pairings(
 code text PRIMARY KEY,
 token_hash text NOT NULL UNIQUE,
 branch_id uuid REFERENCES branches(id),
 expires_at timestamptz NOT NULL
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['promotions','promotion_screens'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY branch_isolation ON %I USING (branch_id=nullif(current_setting(''app.branch_id'',true),'''')::uuid) WITH CHECK (branch_id=nullif(current_setting(''app.branch_id'',true),'''')::uuid)',t);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT,UPDATE,DELETE ON promotions,promotion_screens,promotion_pairings TO shifttrack_app;
 END IF;
END $$;
