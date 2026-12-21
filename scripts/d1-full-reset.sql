-- A.S Aadhaar Desk — FULL D1 DATA RESET
-- DESTRUCTIVE: run ONLY after a verified export/backup and explicit production approval.
-- This deletes application data, accounts/PIN verifiers, sessions, logs, and queued sync payloads.
-- It does NOT drop tables, alter schemas, or touch Google Sheets.
-- Confirm migrations 0002, 0003, and 0004 have been applied before running.
-- First inspect counts with SELECT COUNT(*) from each table.
-- Execute as a single controlled D1 batch; do not run against production by accident.

DELETE FROM app_sheet_sync_outbox;
DELETE FROM app_records;
DELETE FROM app_sessions;
DELETE FROM app_login_attempts;
DELETE FROM app_auth_login_attempts;
DELETE FROM app_auth_credentials;
DELETE FROM app_audit_log;
DELETE FROM app_migration_state;

-- Post-reset verification (run separately):
-- SELECT 'app_records' AS table_name, COUNT(*) AS rows FROM app_records
-- UNION ALL SELECT 'app_sessions', COUNT(*) FROM app_sessions
-- UNION ALL SELECT 'app_login_attempts', COUNT(*) FROM app_login_attempts
-- UNION ALL SELECT 'app_auth_login_attempts', COUNT(*) FROM app_auth_login_attempts
-- UNION ALL SELECT 'app_auth_credentials', COUNT(*) FROM app_auth_credentials
-- UNION ALL SELECT 'app_audit_log', COUNT(*) FROM app_audit_log
-- UNION ALL SELECT 'app_migration_state', COUNT(*) FROM app_migration_state
-- UNION ALL SELECT 'app_sheet_sync_outbox', COUNT(*) FROM app_sheet_sync_outbox;
