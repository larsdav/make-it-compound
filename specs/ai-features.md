# AI Features

## Purpose

All AI features run on **Cloudflare Workers AI** via the `env.AI` binding, routed
through **Cloudflare AI Gateway** (`AI_GATEWAY_URL`) for caching/analytics/rate
limiting. Semantic search uses **Cloudflare Vectorize** (`compound-embeddings`
index, 768-dim BGE). AI is always an enhancement, never on a critical path.

The CLAUDE.md "AI Features" table + [docs/ai-usage.md](../docs/ai-usage.md) are the
authoritative list of wired calls. This spec captures the invariants that keep
them safe and cheap.

## Invariants

- **User isolation in Vectorize is mandatory.** Every `env.VECTORIZE.query()` call
  MUST include `filter: { userId: { $eq: userId } }`. There is no row-level
  security in Vectorize — the filter is the only thing separating users.
- **Every AI call has a deterministic fallback.** An AI call MUST NEVER block page
  render or a critical path. On model failure, show a templated message.
- **Privacy.** Financial data stays inside Cloudflare's network. Session notes are
  encrypted at rest before any AI summary is stored.
- **Only the documented surfaces are wired.** The table below is the source of
  truth. Anything not listed is NOT wired. Four orphan modules
  (`spending-summary.ts`, `tax-suggest.ts`, `session-summary.ts`,
  `session-note-summary.ts`) and Financial Q&A (`financial-qa.ts` + `/api/chat/
  financial`) were DELETED 2026-06-01 — do not resurrect them by name.
- **Per-user cron narratives must be lazy.** The budget-health narrative is
  generated on first `/api/health-score/latest` read and persisted
  (`UPDATE … WHERE narrative IS NULL`, scoped by user_id+score_date), NOT for
  every scored user in the weekly cron. This lazy pattern is the template for any
  future per-user-cron narrative (monthly report, nudge) before lifting the
  cron's `BATCH=200` cap.

## Wired AI surfaces (authoritative)

| Feature | Model | Where | Cached? |
|---|---|---|---|
| Transaction auto-categorization | `llama-3.1-8b-instruct-fast` (guided JSON via `response_format`) | Plaid queue consumer | Gateway 7d |
| Weekly spending insight | `llama-3.1-8b-instruct-fast` | Dashboard (`lib/ai/insights.ts`) | KV 7d |
| Forecast narrative | `llama-3.1-8b-instruct-fast` | `/app/forecast` low weeks | KV 7d |
| Anomaly narration | `llama-3.1-8b-instruct-fast` | Notification + email | No |
| Re-engagement email copy | `llama-3.1-8b-instruct-fast` | Email queue consumer | KV 7d |
| Budget-health narrative | `llama-3.2-3b-instruct` | **Lazy** on first health-score read (`lib/ai/health-narrative.ts`) | DB per user/week |
| Mid-month nudge subject | `llama-3.2-3b-instruct` | Nudge cron → email | No |
| Monthly report narrative | `llama-3.1-8b-instruct-fast` | Monthly-report cron → email + `/app/reports` | No |
| Coach session brief | `llama-3.1-8b-instruct-fast` | `/coach/clients/[id]` | KV 4h |
| Coach bulk outreach personalization | `llama-3.1-8b-instruct-fast` | `/coach/outreach` | No |
| Semantic transaction search | `bge-base-en-v1.5` + Vectorize | Transaction search bar | Vectorize index |
| Sanity content search | `bge-base-en-v1.5` + Vectorize | Marketing site search | Vectorize index |
| Teen budget summary | `llama-3.1-8b-instruct-fast` | Family share link | KV 1mo |

## Edge cases & rationale

- **The live "weekly spending insight" is `lib/ai/insights.ts` (`generateInsight`)**
  — NOT the deleted `spending-summary.ts`. Don't confuse them.
- **`/app/taxes` uses local `TAX_LINES` constants + manual routes**, never an AI
  suggester. No coach save path ever calls a session-note summarizer.
- **All user-facing AI copy addresses the reader in the second person**
  ("you"/"your"), never the third person ("they"/"their"). The prompts pass the
  user's data in third person internally, so each one must explicitly instruct
  second-person output — weekly insight ([lib/ai/insights.ts](../lib/ai/insights.ts)),
  health narrative ([lib/ai/health-narrative.ts](../lib/ai/health-narrative.ts)),
  anomaly alert ([lib/ai/anomaly-narration.ts](../lib/ai/anomaly-narration.ts)),
  re-engagement email ([lib/ai/reengage.ts](../lib/ai/reengage.ts)), the
  monthly-report headline/insight/preview ([lib/reports/monthly.ts](../lib/reports/monthly.ts)),
  and the teen household summary ([lib/ai/teen-summary.ts](../lib/ai/teen-summary.ts),
  spoken directly to the teen as "you"/"your family").
- **Monthly-report "Coach insight" is observational, not advice.** The AI-generated
  fallback (`lib/reports/monthly.ts`) is prompted to state a neutral observation
  about spending — no recommendations or directives. (A coach's own `session_notes`
  summary, when present, takes precedence and may be advice.) Every report surface
  (`/app/reports` `ReportsList`, HTML + text monthly-report emails) MUST render the
  "not financial advice" disclaimer at the bottom — keep all three in sync.
- **If Financial Q&A is reintroduced, cache the classify step separately** — it
  depends only on question text + category names (highly cacheable), unlike the
  per-user narrate step.
- **Cost.** ~$10–20/mo at 1k MAU; ~$80–150/mo at 10k MAU. The lazy-narrative
  pattern is the main lever against cron AI cost.

## Implemented by

- `lib/ai/` — `insights.ts`, `health-narrative.ts`, anomaly/nudge/monthly/coach
  modules; `index.ts` barrel (kept in sync — orphans removed)
- `env.AI` (Workers AI), `AI_GATEWAY_URL` (AI Gateway), `env.VECTORIZE`
  (`compound-embeddings`)
- `src/workers/cron/{weekly-score,nudge,monthly-report}.ts` — narrative crons
- `src/workers/queue-consumer.ts` — auto-categorization on sync

## Tests

- `__tests__/` AI suites (jest, not vitest); fallbacks asserted on model failure
