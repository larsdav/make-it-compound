# Key-Rotation Log

**ISO 27001:2022 A.8.24** | Owner: David Larsen | Started: 2026-07-01

Records rotation of cryptographic keys and high-value secrets. Cadence: target
annually, and **immediately** on suspected exposure or personnel change
([09](../09-cryptography-key-management-policy.md),
[SECURITY.md §6](../../../SECURITY.md)).

| Secret / key | Last rotated | Next due | Rotation method | Notes |
|---|---|---|---|---|
| `DATA_ENCRYPTION_KEY` | (initial provisioning) | 2027-07-01 | Versioned: set old as `DATA_ENCRYPTION_KEY_V<N>`, new as `DATA_ENCRYPTION_KEY`, bump `ENCRYPTION_KEY_VERSION` | Old ciphertext stays readable during rotation. |
| `SESSION_TIMEOUT_SECRET` | (initial) | On incident | Replace Worker secret; forces re-auth | Rotating invalidates active activity cookies. |
| `STEP_UP_SECRET` | (initial) | On incident | Replace Worker secret | Falls back to `SESSION_TIMEOUT_SECRET` if unset. |
| `JOBS_TRIGGER_SECRET` | (initial) | Annually | Rotate on both workers together | Worker-to-worker shared secret. |
| `PADDLE_WEBHOOK_SECRET` / `PADDLE_API_KEY` | (initial) | On incident | Rotate in Paddle + Worker secret | — |
| `PLAID_SECRET` | (initial) | On incident | Rotate in Plaid + Worker secret | — |
| `HEALTH_CHECK_SECRET` | (initial) | Annually | Rotate in CF + GitHub + uptime monitor together | Must match in all three. |

> Fill "Last rotated" with the real date at each rotation. This table lists the
> secrets subject to routine rotation; the full secret inventory is in
> [CLAUDE.md](../../../CLAUDE.md) → Environment Variables.

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-07-01 | Initial issue. |
