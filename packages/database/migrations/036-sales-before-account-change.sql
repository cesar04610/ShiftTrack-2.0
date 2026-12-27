-- Hasta cuándo valió cada versión de una cuenta (contraseña cambiada, cuenta desactivada o
-- eliminada). Una venta cobrada antes de ese momento y enviada después se acepta; sin esta fecha
-- quedaba en revisión. Es global, como users. Los cambios anteriores a esta migración no tienen
-- fecha y siguen yendo a revisión.
CREATE TABLE user_auth_versions(
 user_id uuid NOT NULL REFERENCES users(id),
 auth_version integer NOT NULL,
 ended_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,auth_version)
);
CREATE FUNCTION record_auth_version_end() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO user_auth_versions(user_id,auth_version,ended_at) VALUES(OLD.id,OLD.auth_version,clock_timestamp())
 ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER users_auth_version_end AFTER UPDATE OF auth_version ON users
 FOR EACH ROW WHEN (OLD.auth_version IS DISTINCT FROM NEW.auth_version)
 EXECUTE FUNCTION record_auth_version_end();
-- Aviso al superadministrador cuando alguien cambia el precio de un producto o lo elimina.
ALTER TABLE alert_log DROP CONSTRAINT IF EXISTS alert_log_kind_check;
ALTER TABLE alert_log ADD CONSTRAINT alert_log_kind_check CHECK(kind IN ('late','absent','early_exit','cut_difference','missing_cut','task_incomplete','supplier_difference','cut_edited','backup_failed','price_changed','product_deleted'));
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT ON user_auth_versions TO shifttrack_app;
 END IF;
END $$;
