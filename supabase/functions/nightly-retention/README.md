# nightly-retention

Supabase Edge Function that runs the archive + delete cycle for the three
high-volume tables. Calls the `run_retention()` Postgres function (defined
in migration `0024_retention.sql`) which atomically:

- Archives `transactions_v2` rows older than 24 months → `transactions_archive`
- Archives `audit_log_v2` rows older than 90 days → `audit_log_archive`
- Hard-deletes `audit_log_archive` rows older than 7 years
- Hard-deletes `webhook_events_v2` rows with `status='processed'` older than 90 days
- Flags `failed` / `dead_letter` / stale `received` rows older than 90 days
  for manual review (never deleted)

## Deploy

```bash
# from repo root
supabase functions deploy nightly-retention --no-verify-jwt
supabase secrets set RETENTION_TRIGGER_SECRET=$(openssl rand -hex 32)
```

The function refuses every request without a matching `Authorization: Bearer
$RETENTION_TRIGGER_SECRET` header — 404, not 401, so the URL can't be
confirmed to exist.

## Schedule

Supabase Dashboard → Edge Functions → `nightly-retention` → "Schedule
invocations" → cron `30 3 * * *` (03:30 UTC, just after the 03:15 partition
maintenance window in migration 0023).

Pass the bearer header in the schedule config.

## Manual run

```bash
curl -X POST \
  -H "Authorization: Bearer $RETENTION_TRIGGER_SECRET" \
  https://<project-ref>.supabase.co/functions/v1/nightly-retention
```

Response:

```json
{
  "ok": true,
  "startedAt":  "...",
  "finishedAt": "...",
  "summary": {
    "archive_old_transactions":     0,
    "archive_old_audit_log":         0,
    "delete_old_audit_archive":      0,
    "purge_processed_webhooks":      0,
    "flag_old_unprocessed_webhooks": 0
  }
}
```

Returns 404 on bad / missing auth. Returns 500 on retention failure (with
the detailed error logged server-side, never in the body).
