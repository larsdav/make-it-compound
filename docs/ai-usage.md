# AI Usage in Compound

Last updated: 2026-06-11

All AI calls route through Cloudflare AI Gateway at `AI_GATEWAY_URL` (see [lib/ai/gateway.ts](../lib/ai/gateway.ts)), which provides exact-match response caching (an identical request-body hash only — this is NOT semantic/similarity caching; any change to a batched prompt, e.g. a per-method mapping batch whose unmapped-transaction set shifts between dashboard reads, is a full cache miss, never a partial hit), rate limiting, model fallback, and per-feature analytics. Workers AI calls use the `env.AI` binding with the gateway opts from `aiRunGatewayOpts(feature, cacheTtlSec)`.

> **Authoritative list:** the AI table in [CLAUDE.md](../CLAUDE.md) is the source of truth for which AI calls are wired. Anything not listed there is not live. As of 2026-06-01 the orphan modules `spending-summary.ts`, `tax-suggest.ts`, `session-summary.ts`, `session-note-summary.ts`, and `financial-qa.ts` have been **deleted** (zero callers). Do not re-document them here.

---

## Cost guardrails (read this first)

Four layers keep AI spend bounded. All degrade gracefully — every AI feature has a deterministic fallback, so a tripped guard never blanks the UI.

### 1. Global daily AI-call circuit breaker — [lib/ai/budget.ts](../lib/ai/budget.ts)

A single KV counter (`ai:calls:<YYYY-MM-DD>`, 25h TTL) tracks model calls per UTC day. At the `AI_DAILY_CALL_CAP` ceiling (default 50,000), `withAiBudget()` returns the feature's deterministic fallback **without** calling the model. This is the AI analogue of the Plaid balance-refresh global breaker — a hard backstop against a runaway loop, retry storm, or prompt-injection-amplified fan-out. Fails OPEN if KV is unavailable (dev). Wired into: insights, health-narrative, anomaly-narration, forecast-narrative, reengage, teen-summary, session-brief, and categorize (which also records its per-batch call count); plus semantic transaction search + transaction-embedding upsert ([lib/ai/embeddings.ts](../lib/ai/embeddings.ts)), which honor the same breaker via a direct `aiBudgetExhausted()` check + `recordAiCalls()` and count toward `AI_DAILY_CALL_CAP` (2026-07-08 — previously omitted). **2026-07-10:** three previously-unguarded single-call AI surfaces were wrapped in `withAiBudget()` (same fallback-on-exhaustion contract as everything else here) — the winback day-7 personalization (`generateDay7Observation`, [src/workers/cron/winback.ts](../src/workers/cron/winback.ts)), the monthly-report one-sentence narratives (`aiOneSentence` — headline/coach-insight/next-month-preview, [lib/reports/monthly.ts](../lib/reports/monthly.ts)), and the mid-month nudge subject line (`generateSubject`, [src/workers/cron/nudge.ts](../src/workers/cron/nudge.ts)). The winback call previously had NO gateway options at all (uncached, unmetered, invisible to the AI Gateway dashboard) and now also carries `aiRunGatewayOpts("winback_day7", 86400)`; the monthly-report and nudge calls already routed through the gateway and only gained the budget-breaker wrap.

### 1b. Per-user daily gate (interactive surfaces) — [lib/ai/budget.ts](../lib/ai/budget.ts)

Interactive per-user surfaces (Ask Compound) additionally check a per-user KV counter (`ai:user:<userId>:<YYYY-MM-DD>`, 25h TTL) capped at `AI_USER_DAILY_CALL_CAP` (default 50) — `userBudgetExhausted()` / `recordUserCall()`, or the combined `withUserBudget()` which enforces the global breaker AND the per-user gate in one call. Stops a single user from consuming a disproportionate share of the global budget. Same semantics as the global breaker: non-atomic soft cap, fails OPEN when KV is unavailable, tripped gates serve the deterministic fallback and emit `ai.user_budget_exhausted` metrics.

The five new Claude-tier features run on open Workers AI models pinned in [lib/ai/models.ts](../lib/ai/models.ts) (`gpt-oss-120b` reasoning / Gemma 4 26B summarize / Qwen3 30B classify) — in-network via `env.AI.run()`, no third-party key. Pre-existing features keep their per-feature `MODEL` constants.

### 2. Per-sync categorization volume cap — [lib/ai/categorize.ts](../lib/ai/categorize.ts)

A first Plaid link pulls 24 months of history; a heavy spender can be 2,000+ novel transactions. `categorizePlaidTransactions` caps the AI'd set at `AI_CATEGORIZE_MAX_PER_SYNC` (default 400), recent-first ([lib/plaid/sync.ts](../lib/plaid/sync.ts) sorts by date desc). The older tail is left uncategorized (`category_id NULL`) — rules/PFC still apply, and the user can re-categorize on view. Stops a backfill fanning out into hundreds of model calls in one sync.

A parallel per-sync cap governs embeddings: `upsertTransactionEmbeddings` ([lib/ai/embeddings.ts](../lib/ai/embeddings.ts)) caps the embedded set at `AI_EMBED_MAX_PER_SYNC` (default 400, input order) after the global-breaker check. The dropped tail is re-covered by the nightly vectorize-backfill cron (`src/workers/cron/vectorize-backfill.ts`, ≤500 txns/run until the KV completion flag `vectorize_method_backfill_complete`), so no transaction is permanently left un-embedded.

### 3. Activity-gated cron narratives

The per-user crons (nudge, monthly-report) only spend an AI call to personalize copy for users who opened the app within 30 days, read from `active_sessions.last_active_at` (middleware-stamped). Inactive users still get the email — with deterministic templated copy. The weekly budget-health narrative is already lazy (generated on first dashboard read, not in the cron). All three per-user crons now cursor-paginate by `user_id` (via the fanout producer, [src/workers/cron/fanout-producer.ts](../src/workers/cron/fanout-producer.ts)) so the `BATCH` cap covers every eligible user across runs instead of re-processing the same first page.

Plus the email plan-limit gate ([src/workers/queue-consumer.ts](../src/workers/queue-consumer.ts)): deferrable digest/nudge mail is dropped at ≥95% of the Resend plan so we never tip into overage billing (transactional mail is unaffected — it uses the inline send path).

### 4. Per-method mapping negative cache — [lib/budget-methods/categorize-shared.ts](../lib/budget-methods/categorize-shared.ts)

A transaction that never clears a method mapper's 0.7 confidence threshold used to be resubmitted to the model on every dashboard read, forever — both household members' passes amplify it (the summary route maps each member's spend separately), and unlike the AI Gateway cache above this resubmission was ALWAYS a full cache miss, since the unmapped batch (and so the prompt) shifts on every pass. `recentlyFailedMapIds`/`recordFailedMapIds` give each of the four method mappers (zero-based, 50/30/20, envelope, custom — all share the helper) a 48h KV negative cache, one entry per `(method, writerId)` keyed `mapfail:<method>:<writerId>`: read once before building a batch to exclude ids that failed recently, written once after with whatever stayed below threshold. At most 2 extra KV ops per mapping pass (often 1, since a healthy pass with nothing newly stuck skips the write). A parse failure / thrown batch never poisons the cache (gated on the batch mapper's `aiRan` flag); a newly-created category/bucket isn't explicitly busted — a stuck id just self-heals once its 48h entry lapses.

---

## Feature Map

| # | Feature | File | Model | Where | Cache |
|---|---|---|---|---|---|
| 1 | Transaction auto-categorization | [lib/ai/categorize.ts](../lib/ai/categorize.ts) | `llama-3.1-8b-instruct-fast` (guided JSON via `response_format`) | Plaid queue consumer | Gateway 7d (low hit — batches unique). Per-sync cap + budget guard. |
| 2 | Weekly spending insight | [lib/ai/summaries/](../lib/ai/summaries/) (method-routed; neutral fallback [lib/ai/insights.ts](../lib/ai/insights.ts)) | `llama-3.1-8b-instruct-fast` | `GET /api/insights/latest` → dashboard | KV per ISO-week, household-scoped |
| 3 | Forecast low-week narrative | [lib/ai/forecast-narrative.ts](../lib/ai/forecast-narrative.ts) | `llama-3.1-8b-instruct-fast` | `/app/forecast` negative weeks | KV per (user, week, bill-fingerprint) 7d |
| 4 | Spending anomaly narration | [lib/ai/summaries/](../lib/ai/summaries/) (method-routed; neutral fallback [lib/ai/anomaly-narration.ts](../lib/ai/anomaly-narration.ts)) | `llama-3.1-8b-instruct-fast` | Plaid queue → notification + email | None (one-shot) |
| 5 | Re-engagement email copy | [lib/ai/summaries/](../lib/ai/summaries/) (method-routed; neutral fallback [lib/ai/reengage.ts](../lib/ai/reengage.ts)) | `llama-3.1-8b-instruct-fast` | Email queue consumer | KV per (user, week) 2d |
| 6 | Budget-health narrative | [lib/ai/health-narrative.ts](../lib/ai/health-narrative.ts) | `llama-3.2-3b-instruct` | **Lazy** — first `/api/health-score/latest` read, persisted to row | DB (per user/week) |
| 7 | Mid-month nudge subject | [src/workers/cron/nudge.ts](../src/workers/cron/nudge.ts) | `llama-3.2-3b-instruct` | Nudge cron → email | None. **Activity-gated** — templated for inactive users. |
| 8 | Monthly report narrative | [lib/reports/monthly.ts](../lib/reports/monthly.ts) | `llama-3.1-8b-instruct-fast` | Monthly-report cron + `/app/reports` | None. **Activity-gated** in the cron. |
| 9 | Coach session brief | [lib/coach/session-brief.ts](../lib/coach/session-brief.ts) | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `/coach/clients/[id]` + cadence cron | KV 4h |
| 9a | Coach session prep | [lib/ai/summaries/](../lib/ai/summaries/) (method-routed) | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `POST /api/coach/clients/[clientId]/session-prep` → dashboard slide-over | KV 4h per (client, month) |
| 9b | Session note summary | [lib/ai/note-summary.ts](../lib/ai/note-summary.ts) | `gemma-4-26b-a4b-it` (`AI_MODELS.summarize`) | `GET /api/coach/clients/[clientId]/notes/[noteId]/summary` → notes-page callout | KV 24h per (coach, note) — short paraphrase only, never the note body; never written to D1 |
| 10 | Coach bulk outreach personalization | [lib/coach/bulk-email.ts](../lib/coach/bulk-email.ts) | `gemma-4-26b-a4b-it` (`AI_MODELS.summarize`) | `/coach/outreach` | None. Hard-capped: 1 send/coach/day, ≤30 recipients. |
| 10b | Ask Compound — classify | [lib/ai/ask.ts](../lib/ai/ask.ts) | `qwen3-30b-a3b-fp8` (`AI_MODELS.classify`) | `POST /api/ask` step 1 — intent + data-slice routing; doubles as the off-topic gate | KV 1h per sha256(question + sorted category names); Gateway 1h. **Per-user gated** (`withUserBudget`). |
| 10c | Ask Compound — answer | [lib/ai/ask.ts](../lib/ai/ask.ts) + [lib/ai/ask-data.ts](../lib/ai/ask-data.ts) | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `POST /api/ask` step 2 → `/app/ask` + mobile Ask screen | None (answers are per-user data). **Per-user gated** (`withUserBudget`, `AI_USER_DAILY_CALL_CAP` default 50 — both steps count) + 20/min route rate limit. Off-topic short-circuits before this step. |
| 11 | Semantic transaction search (method-scoped) | [lib/ai/embeddings.ts](../lib/ai/embeddings.ts) + [lib/budget-methods/mapping.ts](../lib/budget-methods/mapping.ts) | `bge-base-en-v1.5` + Vectorize | "Smart matches" on `/app/transactions` (`POST /api/app/transactions/search`, 30/min/user) + coach mirror (`POST /api/coach/clients/[id]/transactions/search`) | Embed text gateway-cached 30d. Rebuilt 2026-06-11 (pipeline had been offline since 2026-05-28); nightly backfill ≤500 txns/run until KV `vectorize_method_backfill_complete`. |
| 12 | Sanity content search | [lib/ai/embeddings.ts](../lib/ai/embeddings.ts) | `bge-base-en-v1.5` + Vectorize | `GET /api/search` (public) | Vectorize index. KV-rate-limited per IP. |
| 13 | Teen budget summary | [lib/ai/teen-summary.ts](../lib/ai/teen-summary.ts) | `llama-3.1-8b-instruct-fast` | `/share/[id]?view=teen` | KV per (share, month) 1mo |
| 14 | Zero-based transaction mapping | [lib/budget-methods/zero-based/categorize.ts](../lib/budget-methods/zero-based/categorize.ts) | `llama-3.1-8b-instruct-fast` (guided JSON) | Lazy on `GET /api/zero-based/summary` | Gateway 7d. Capped ≤100 txns/call, confidence ≥ 0.7 |
| 15 | 50/30/20 bucket mapping | [lib/budget-methods/fifty-thirty-twenty/categorize.ts](../lib/budget-methods/fifty-thirty-twenty/categorize.ts) | `llama-3.1-8b-instruct-fast` (guided JSON) | Lazy on `GET /api/fifty-thirty-twenty/summary` | Gateway 7d. Capped ≤100 txns/call, confidence ≥ 0.7 |

---

## AI rules

- **User isolation in Vectorize is mandatory.** Every `env.VECTORIZE.query()` MUST include `filter: { userId: { $eq: userId } }`. There is no row-level security in Vectorize — the filter is the only thing separating users.
- **All AI calls must have a deterministic fallback** and must never block page render or a critical path. The `withAiBudget()` wrapper enforces the fallback contract at the budget boundary.
- **Privacy:** financial data stays inside Cloudflare's network. Workers AI does not log requests by default. Session notes are encrypted at rest before any AI summary is stored.
- **New AI call sites** should route through `withAiBudget(env, feature, run, fallback)` so they're covered by the global breaker, and prefer a KV/Gateway cache key when the prompt is reused.

---

## Cost estimate

Per-user features (categorization, insights) scale linearly with active users; cached + activity-gated features scale sublinearly. Estimate: **~$10–20/month at 1k MAU, ~$80–150/month at 10k MAU** — well inside subscription margin. The guardrails above cap the worst case rather than the steady state: a regression that would previously have run unbounded now tops out at `AI_DAILY_CALL_CAP` calls/day.
