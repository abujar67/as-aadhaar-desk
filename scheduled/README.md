# Cloudflare Scheduled Jobs — deployment checklist

This is a **separate Cloudflare Worker**, not a Pages Function. Committing this directory does not enable its schedules.

## Required bindings (Cloudflare Worker settings)
- D1 database binding: `DB` — bind the **same existing D1** used by the preview Pages app.
- Private R2 bucket binding: `BACKUP_BUCKET` — create a private bucket with backups retained according to your policy.
- Encrypted secrets: `DATA_ENCRYPTION_KEY` (must match existing D1 data key), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID`.

## Cron schedules (UTC)
- `30 15 * * *` = 9:00 PM India time: Daily report; weekly report on Sunday; monthly report on the last calendar day.
- `0 21 * * *` = 2:30 AM India time: Daily backup (next local day).

Deploy `scheduled/worker.js` as the Worker entry point, with the two schedules above. Configure secrets in Cloudflare, never commit them. **Do not deploy to Production or turn off Apps Script triggers until this Worker has passed tests.**

## Acceptance checks
1. Manually run a report in a safe test environment and confirm Telegram delivery, including expected daily counts.
2. Run a backup and verify the private R2 object exists and its JSON contains `app_records`.
3. Verify that the backup can be restored to an **isolated test D1 database** without touching live records.
4. Confirm two scheduled executions and no duplicate reports.
5. Only then disable the three Apps Script Telegram triggers and old daily-backup trigger. Keep the old script project for rollback.

## Important limits
- This is a D1 backup, **not** a Google Drive backup.
- D1 data is encrypted in `app_records`; securely retain the matching encryption key separately or a restore may be unreadable.
- R2 is a separate Cloudflare service and may incur charges depending on usage.
- The scheduled Worker does not currently send an alert if a cron invocation fails before it can reach Telegram; inspect Cloudflare Worker logs.
- BGL slip photos are not stored in D1 and are **not included** in this backup.
