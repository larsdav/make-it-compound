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
- **Cost guards are layered and fail OPEN.** Background/shared surfaces run under
  the global daily breaker (`withAiBudget`, `AI_DAILY_CALL_CAP`); interactive
  per-user surfaces (Ask) additionally run under the per-user daily gate
  (`withUserBudget` / `userBudgetExhausted`, `AI_USER_DAILY_CALL_CAP` default 50)
  — both in [lib/ai/budget.ts](../lib/ai/budget.ts). A tripped gate serves the
  feature's deterministic fallback; an unavailable KV never blocks the call.
  New Claude-tier features pin their Workers-AI model IDs in
  [lib/ai/models.ts](../lib/ai/models.ts) (reasoning/summarize/classify roles);
  pre-existing features keep their per-feature `MODEL` constants.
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
| Coach session brief | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `/coach/clients/[id]` | KV 4h |
| Session note summary | `gemma-4-26b-a4b-it` (`AI_MODELS.summarize`) | `GET /api/coach/clients/[clientId]/notes/[noteId]/summary` → notes page callout | KV 24h per (coach, note) |
| Coach bulk outreach personalization | `gemma-4-26b-a4b-it` (`AI_MODELS.summarize`) | `/coach/outreach` | No |
| Ask Compound — classify | `qwen3-30b-a3b-fp8` (`AI_MODELS.classify`) | `POST /api/ask` step 1 (`lib/ai/ask.ts`) | KV 1h per sha256(question + sorted category names) |
| Ask Compound — answer | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `POST /api/ask` step 2 → `/app/ask` + mobile `ask.tsx` | No (per-user gated) |
| Semantic transaction search | `bge-base-en-v1.5` + Vectorize | Transaction search bar | Vectorize index |
| Sanity content search | `bge-base-en-v1.5` + Vectorize | Marketing site search | Vectorize index |
| Teen budget summary | `llama-3.1-8b-instruct-fast` | Family share link | KV 1mo |

## Edge cases & rationale

- **The live "weekly spending insight" is `lib/ai/insights.ts` (`generateInsight`)**
  — NOT the deleted `spending-summary.ts`. Don't confuse them.
- **`/app/taxes` uses local `TAX_LINES` constants + manual routes**, never an AI
  suggester. No coach SAVE path ever calls a session-note summarizer — the
  note-summary feature is read-only (lazy `GET .../summary`, owning coach only,
  admin bypass refused; [lib/ai/note-summary.ts](../lib/ai/note-summary.ts)).
  It operates on the decrypted note in memory via Workers AI (in-network — the
  note never leaves Cloudflare); only the short plaintext paraphrase is KV-cached,
  never written back to D1, and `null` means "no summary" — the UI degrades
  silently, never errors.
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
- **Ask Compound ("observe, not advise" — same rule as the monthly report).**
  The answer step's system message scope-locks the model to the user's own data,
  forbids financial/investment/tax advice, and instructs a one-sentence decline
  on out-of-scope or instruction-override attempts. Scope is enforced twice:
  the system message AND the classify step, which doubles as the abuse filter —
  `intent:"off_topic"` short-circuits BEFORE the answer model (one cheap
  classify call, zero answer calls, no data fetched) and returns a constant
  redirect string. Off-topic turns fire `ask_off_topic` (userId only — NEVER
  question text) and still count against the per-user daily cap; there is no
  separate off-topic sub-limit. The classify step is cached separately because
  it depends only on question text + category names (the answer step is
  per-user data and never cached). `dataNeeded` from the classifier is
  validated against the `DataKey` union in
  [lib/ai/ask-data.ts](../lib/ai/ask-data.ts) — a hallucinated key never
  reaches a fetcher. Stateless: no multi-turn history is stored or sent,
  nothing persists to D1. The deleted `financial-qa.ts` / `/api/chat/financial`
  names stay dead — the rebuild lives in `lib/ai/ask.ts` + `lib/ai/ask-data.ts`
  behind `POST /api/ask`.
- **Reasoning models: `max_tokens` covers thinking + answer.** Qwen3 and
  gpt-oss emit their chain-of-thought into `reasoning_content` (separate from
  `message.content`), and BOTH channels count against `max_tokens`. A cap the
  model can exhaust mid-reasoning returns `content: null` with
  `finish_reason:"length"` — the caller's empty-text path then serves the
  fallback. This silently broke ALL of Ask (classify at 150 failed on every
  question; the answer step at 250 failed whenever reasoning ran long) until
  2026-06-11. Caps on `AI_MODELS.classify`/`AI_MODELS.reasoning` calls MUST
  leave reasoning headroom (current: 800 classify, 1024 ask answer / session
  brief — observed reasoning alone can exceed 150 tokens on trivial prompts).
  The llama/gemma callers are non-reasoning and keep their tight caps.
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
