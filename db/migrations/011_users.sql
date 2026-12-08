-- 011: user accounts (see backend/src/users.ts). Passwords are scrypt hashes. source 'env' = copied from .env at every
-- start (managed in .env); 'db' = created in the app. session_version ends old sessions after a password / role change.
CREATE TABLE IF NOT EXISTS users (
  id              SERIAL      PRIMARY KEY,
  name            TEXT        NOT NULL UNIQUE,
  role            TEXT        NOT NULL CHECK (role IN ('viewer', 'operator', 'admin')),
  password_hash   TEXT        NOT NULL,
  source          TEXT        NOT NULL DEFAULT 'db' CHECK (source IN ('env', 'db')),
  session_version INTEGER     NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
