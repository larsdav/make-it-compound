# Compound — Cloudflare Infrastructure Registry

> **Superseded.** The current, code-verified infrastructure map — both workers,
> all bindings, the six D1 DBs, KV/R2/Vectorize/AI/Queues/DOs/Workflows, crons,
> and the deploy procedure — lives in
> **[docs/architecture/02-infrastructure.md](architecture/02-infrastructure.md)**
> (the annotated map of `wrangler.jsonc` + `wrangler.consumer.jsonc`). This file
> is retained only as the registry of **provisioned resource IDs** (the manual
> equivalent of Terraform state), since those ids aren't reproduced in the
> architecture doc.

Cloudflare Account: `Dlarsen@autoinsync.com's Account` — `64aa1ee0afc40580ee580b68139fd0ed`
Managed via Wrangler CLI (no Terraform). Keep this table in sync whenever a
`wrangler … create` adds a resource.

## D1 databases (prod)

| Name | Binding | Database ID |
|---|---|---|
| compound-core | `DB_CORE` | `ff53caaa-1e44-4d3e-80e4-e2d05b28b64b` |
| compound-ledger | `DB_LEDGER` | `9de7edc2-1172-496d-92ea-0cffe3f0071a` |
| compound-audit | `DB_AUDIT` | `6926b394-02c0-4299-90e0-b954e3028b55` |
| compound-sessions | `DB_SESSIONS` | `0d0d491a-32d6-4357-841d-ef1d39067c6b` |
| compound-cache | `DB_CACHE` | `c03bd0a5-60a3-4fcd-84fc-9a610bb410a9` |
| compound-notifs | `DB_NOTIFS` | `3a0852ec-3435-4d77-86f2-007e82f7fb7d` |

Dev variants append `-dev` to each `database_name` with separate ids — see
`wrangler.jsonc` / `wrangler.consumer.jsonc` for the authoritative binding list
(which also covers KV, R2, Vectorize, AI Gateway, Queues, Durable Objects, and
Workflows).
