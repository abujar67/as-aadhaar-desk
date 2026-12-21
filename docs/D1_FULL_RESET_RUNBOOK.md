# A.S Aadhaar Desk — Full D1 Reset Runbook

## User-approved intent
The user has approved a full clear of the app's D1 data so the app can start fresh. Their separate Google Sheets containing historical Entry data must remain untouched.

## Status
Preparation only. This runbook and SQL are not a live reset. No D1 query has been executed, no Cloudflare database has been changed, and no production deployment has been made.

## What the reset removes
- All normalized application records in `app_records` (Entries, Staff, Agents, Payments, Salary, Attendance, Investments, weekly/daily closings, and other collections stored there).
- All sessions and login throttling state.
- All PIN credential verifiers and Admin/Staff account credentials in `app_auth_credentials`.
- Audit/login activity logs.
- Migration-state bookkeeping.
- Pending/sent Sheets outbox payloads.

## What it does not touch
- Any Google Sheets spreadsheet or data in it.
- D1 schema/table definitions or migrations.
- GitHub source code or Cloudflare Pages assets.

## Mandatory gates before production execution
1. Confirm the exact Cloudflare account, D1 database name/ID, and environment (production vs preview). Never infer these from a branch or Pages URL.
2. Export a complete D1 backup and verify that it can be read. Keep the backup outside the database being reset.
3. Inventory every table in the target D1 database. This SQL covers the normalized D1 tables introduced by migrations 0002–0004. If legacy tables such as `app_state` or other app-specific tables still contain user data, inspect and explicitly include them only after identifying their schema and purpose.
4. Confirm migration 0004 exists in the target database before running the outbox DELETE. If it is not applied, remove that statement from the execution batch rather than applying a schema migration solely to clear data.
5. Confirm the separate Google Sheets are not connected to a destructive cleanup workflow. The reset must not call Sheets API or delete Sheet rows.
6. Run pre-reset row counts and retain them with the backup record.
7. Execute `scripts/d1-full-reset.sql` only after all gates pass.
8. Run the post-reset count queries and confirm all covered tables are empty.
9. Bootstrap a new Admin securely, then recreate Staff and Agent accounts/PINs. PINs must never be shared in chat or committed to source control.
10. Run preview login and role/permission tests before any production app switch.

## Operational cautions
- This is a destructive, irreversible action unless the backup is restored.
- Do not reset production merely because the feature branch contains this script.
- The user approved the full-clear intent, but the exact production database identity, backup verification, table inventory, and execution result must still be established before running.
- Do not delete the old Google Sheets; they are the user's historical source and future migration source.
