-- Respaldos automáticos en Google Drive. Es configuración global de la instalación (como
-- auth_sessions), no de una sucursal: el respaldo cubre todas. Solo el superadministrador la usa.
-- El permiso de Google se guarda cifrado con la clave del servidor; nunca en texto claro.
CREATE TABLE backup_settings (
 id integer PRIMARY KEY DEFAULT 1 CHECK (id=1),
 -- Marca los archivos de esta instalación, para no tocar los de otra que use la misma cuenta.
 instance_id uuid NOT NULL DEFAULT gen_random_uuid(),
 frequency text NOT NULL DEFAULT 'weekly' CHECK (frequency IN ('weekly','biweekly','monthly','off')),
 refresh_token text,
 google_account text,
 folder_id text,
 connected_at timestamptz,
 connected_by uuid REFERENCES users(id)
);
INSERT INTO backup_settings(id) VALUES(1);
CREATE TABLE backup_runs (
 id uuid PRIMARY KEY,
 kind text NOT NULL CHECK (kind IN ('manual','scheduled')),
 status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','failed')),
 requested_by uuid REFERENCES users(id),
 started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 file_name text,
 file_id text,
 size_bytes bigint,
 row_count bigint,
 error_code text,
 error_message text
);
CREATE INDEX backup_runs_recent ON backup_runs(started_at DESC);
-- Autorización de Google en curso (10 minutos, un solo uso).
CREATE TABLE backup_oauth_states (
 state_hash text PRIMARY KEY CHECK (state_hash ~ '^[a-f0-9]{64}$'),
 user_id uuid NOT NULL REFERENCES users(id),
 auth_version integer NOT NULL,
 redirect_uri text NOT NULL,
 expires_at timestamptz NOT NULL,
 used_at timestamptz
);
-- Aviso al superadministrador cuando un respaldo falla.
ALTER TABLE alert_log DROP CONSTRAINT IF EXISTS alert_log_kind_check;
ALTER TABLE alert_log ADD CONSTRAINT alert_log_kind_check CHECK(kind IN ('late','absent','early_exit','cut_difference','missing_cut','task_incomplete','supplier_difference','cut_edited','backup_failed'));
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT,UPDATE ON backup_settings,backup_runs,backup_oauth_states TO shifttrack_app;
 END IF;
END $$;
