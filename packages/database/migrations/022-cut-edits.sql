-- Correcciones de cortes: el administrador o el superadministrador modifica un corte ya guardado.
-- El corte queda con los valores corregidos y cada modificación se conserva aquí con los valores
-- anteriores y los nuevos, quién la hizo y el motivo. Caja general recibe la diferencia como un
-- movimiento nuevo; el movimiento original del corte no se toca.
CREATE TABLE cut_edits(
 branch_id uuid NOT NULL REFERENCES branches(id),
 id uuid NOT NULL,
 cut_id uuid NOT NULL,
 actor_user_id uuid NOT NULL REFERENCES users(id),
 reason text NOT NULL,
 before jsonb NOT NULL,
 after jsonb NOT NULL,
 edited_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(branch_id,id),
 FOREIGN KEY(branch_id,cut_id) REFERENCES cuts(branch_id,id)
);
CREATE INDEX cut_edits_cut ON cut_edits(branch_id,cut_id,edited_at);
ALTER TABLE cut_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE cut_edits FORCE ROW LEVEL SECURITY;
CREATE POLICY branch_isolation ON cut_edits USING (branch_id=nullif(current_setting('app.branch_id',true),'')::uuid) WITH CHECK (branch_id=nullif(current_setting('app.branch_id',true),'')::uuid);
-- Última modificación, para marcar el corte en pantalla sin leer el historial.
ALTER TABLE cuts ADD COLUMN edited_at timestamptz;
-- Aviso al superadministrador cuando alguien modifica un corte.
ALTER TABLE alert_log DROP CONSTRAINT IF EXISTS alert_log_kind_check;
ALTER TABLE alert_log ADD CONSTRAINT alert_log_kind_check CHECK(kind IN ('late','absent','early_exit','cut_difference','missing_cut','task_incomplete','supplier_difference','cut_edited'));
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT ON cut_edits TO shifttrack_app;
 END IF;
END $$;
