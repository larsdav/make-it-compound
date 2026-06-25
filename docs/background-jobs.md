# Background Jobs

> **Superseded.** This doc described an earlier design (a separate `mic-cron`
> Worker polling `/api/jobs/*`, a Supabase-backed `transactions_sync_queue` job
> table, circuit breakers) that no longer exists. The current async architecture
> — five Cloudflare Queues + DLQ consumed by the consumer worker's `queue()`
> handler, and crons consolidated into `scheduled()` in
> `src/workers/queue-consumer.ts` — is documented in:
>
> - **[docs/architecture/02-infrastructure.md](architecture/02-infrastructure.md)** §§3–4 — queues, crons, the consumer worker
> - **[docs/architecture/07-domains-and-flows.md](architecture/07-domains-and-flows.md)** — end-to-end async flows (Plaid sync, billing webhook, account deletion)
> - **[docs/workflows.md](workflows.md)** — the two Cloudflare Workflows (Plaid onboarding, account deletion) in depth
> - **[specs/background-jobs-and-workers.md](../specs/background-jobs-and-workers.md)** — the behavioral contract (DLQ rules, idempotency, `JOBS_TRIGGER_SECRET`)
>
> `/api/jobs/*` survives only as a **reconciliation** path (draining stuck rows),
> not the primary one — see the spec above.
