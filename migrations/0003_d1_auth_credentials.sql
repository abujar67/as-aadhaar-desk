-- A.S Aadhaar Desk: dedicated D1 authentication credentials.
-- Additive only. Does not switch D1 Primary or modify existing records/sessions.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_auth_credentials (
  credential_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'STAFF')),
  lookup_digest TEXT NOT NULL UNIQUE,
  pin_salt TEXT NOT NULL,
  pin_verifier TEXT NOT NULL,
  kdf_iterations INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by TEXT,
  UNIQUE (role, account_id)
);

CREATE INDEX IF NOT EXISTS idx_app_auth_credentials_account
  ON app_auth_credentials (role, account_id, is_active);

CREATE TABLE IF NOT EXISTS app_auth_login_attempts (
  attempt_key TEXT PRIMARY KEY,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL,
  blocked_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_app_auth_attempts_blocked
  ON app_auth_login_attempts (blocked_until);

-- Notes:
-- * lookup_digest is a server-keyed HMAC digest of normalized PIN input, never a plain PIN.
-- * pin_verifier is a salted PBKDF2-SHA-256 verifier; plaintext PINs are never stored.
-- * Every account (ADMIN and STAFF) uses exactly four numeric PIN digits.
-- * Every active account has a unique PIN; Admin is identified by its configured account mapping.
-- * Leading zeroes are significant. PINs must always be handled as strings.
-- * Login accepts only the PIN; the server resolves the account and role without client role/ID input.
-- * All credential writes and login checks must happen server-side after API/session
--   compatibility work is completed. Do not expose this table to browser queries.
