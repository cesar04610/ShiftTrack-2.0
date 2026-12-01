-- Conexiones de inteligencia artificial por MCP con OAuth 2.1 (solo lectura).
-- Identidad global, como auth_sessions: la sucursal de cada conexión se comprueba en el código y
-- las consultas corren después en una transacción con RLS de esa sucursal.
-- Solo se guardan hashes SHA-256 de solicitudes, códigos, tokens y secretos.
-- No se borra nada: revocar o vencer conserva el historial de quién conectó qué y cuándo.
CREATE TABLE oauth_clients (
 client_id text PRIMARY KEY,
 secret_hash text CHECK (secret_hash ~ '^[a-f0-9]{64}$'),
 metadata jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- Solicitud de autorización mientras la persona inicia sesión y elige sucursal (10 minutos).
CREATE TABLE oauth_requests (
 request_hash text PRIMARY KEY CHECK (request_hash ~ '^[a-f0-9]{64}$'),
 client_id text NOT NULL REFERENCES oauth_clients(client_id),
 redirect_uri text NOT NULL,
 code_challenge text NOT NULL,
 state text,
 scopes text[] NOT NULL,
 resource text NOT NULL,
 accounts jsonb,
 expires_at timestamptz NOT NULL,
 finished_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- Una conexión autorizada: una aplicación, una persona y una sucursal.
CREATE TABLE oauth_grants (
 id uuid PRIMARY KEY,
 client_id text NOT NULL REFERENCES oauth_clients(client_id),
 client_name text NOT NULL,
 redirect_uri text NOT NULL,
 user_id uuid NOT NULL REFERENCES users(id),
 branch_id uuid NOT NULL REFERENCES branches(id),
 auth_version integer NOT NULL,
 scopes text[] NOT NULL,
 resource text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 last_used_at timestamptz,
 revoked_at timestamptz,
 revoked_by uuid REFERENCES users(id)
);
CREATE INDEX oauth_grants_branch ON oauth_grants(branch_id, created_at DESC);
CREATE TABLE oauth_codes (
 code_hash text PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
 grant_id uuid NOT NULL REFERENCES oauth_grants(id),
 code_challenge text NOT NULL,
 redirect_uri text NOT NULL,
 expires_at timestamptz NOT NULL,
 used_at timestamptz
);
CREATE INDEX oauth_codes_grant ON oauth_codes(grant_id);
CREATE TABLE oauth_tokens (
 token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
 grant_id uuid NOT NULL REFERENCES oauth_grants(id),
 kind text NOT NULL CHECK (kind IN ('access','refresh')),
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX oauth_tokens_grant ON oauth_tokens(grant_id);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shifttrack_app') THEN
  GRANT SELECT,INSERT,UPDATE ON oauth_clients,oauth_requests,oauth_grants,oauth_codes,oauth_tokens TO shifttrack_app;
 END IF;
END $$;
