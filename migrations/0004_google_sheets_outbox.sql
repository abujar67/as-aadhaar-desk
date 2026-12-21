-- A.S Aadhaar Desk: durable encrypted Google Sheets write-through queue.
-- Additive only. No existing business records are modified or deleted.
-- Queue payloads are encrypted with the existing DATA_ENCRYPTION_KEY so an
-- Entry can be delivered to Sheets before its D1 copy is eligible for retention cleanup.

CREATE TABLE IF NOT EXISTS app_sheet_sync_outbox (
  outbox_id TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'RETRY')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  UNIQUE (collection, record_id)
);

CREATE INDEX IF NOT EXISTS idx_sheet_outbox_pending
  ON app_sheet_sync_outbox (status, next_attempt_at, created_at);

CREATE INDEX IF NOT EXISTS idx_sheet_outbox_retention
  ON app_sheet_sync_outbox (collection, record_id, status);
