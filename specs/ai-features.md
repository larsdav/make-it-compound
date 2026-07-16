# AI Features

## Purpose

All AI features run on **Cloudflare Workers AI** via the `env.AI` binding, routed
through **Cloudflare AI Gateway** (`AI_GATEWAY_URL`) for caching/analytics/rate
limiting. Semantic search uses **Cloudflare Vectorize** — TWO indexes since
2026-07-14 (both 768-dim BGE): `compound-embeddings` (`VECTORIZE`, transactions
only, per-user) and `compound-content` (`VECTORIZE_CONTENT`, main worker only,
Sanity blog/resources/courses — split out so the PUBLIC unauthenticated
`/api/search` path queries an index that physically holds no user data).
**Per-env like D1/R2/queues:** dev binds `compound-embeddings-dev` /
`compound-content-dev` (until 2026-07-14 dev's `VECTORIZE` pointed at the PROD
transaction index; the dev content index is a full mirror of prod's — same
public content). AI is always an enhancement, never on a critical path.

The CLAUDE.md "AI Features" table + [docs/ai-usage.md](../docs/ai-usage.md) are the
authoritative list of wired calls. This spec captures the invariants that keep
them safe and cheap.

## Invariants

- **AI opt-out is honored on every user-data AI surface (Privacy Policy §9).**
  `profiles.ai_opt_out` (migration 0090) is checked via `isAiOptedOut` /
  `filterAiOptedOut` ([lib/ai/opt-out.ts](../lib/ai/opt-out.ts), KV-cached
  5 min, fail-open) and every surface that would put the user's transaction
  or budget data into a prompt/embedding serves its deterministic fallback
  instead. Gates: the four `lib/ai/summaries` public functions (session prep
  → null, spending summary → null, anomaly → templated text, re-engagement →
  `REENGAGE_FALLBACK`), `generateInsight`, `narrateForecastWeek`,
  `answerQuestion` (returns `AI_OPT_OUT_MESSAGE`), Plaid-sync categorization
  (rules + PFC still apply; model pass skipped), the three method mappers'
  `mapUnmapped*` + custom `recategorizeRecentTransactions`,
  `upsertTransactionEmbeddings` (rows filtered) + `searchTransactions` (ids
  filtered — covers household partners and coach search), the health
  narrative (`generateHealthNarrative` now takes the score-owner's `userId`
  and self-checks `isAiOptedOut` before any model call, returning
  `fallbackNarrative` — its route caller keeps its own gate as
  defense-in-depth), `generateTeenSummary`
  (gates on the link OWNER), `buildSessionBrief` (no suggested topics),
  bulk-outreach personalization (literal template), the monthly-report
  narrative and nudge subject (their `useAi` flags). The note summarizer is
  NOT gated — it processes the coach's own authored note, not client
  transaction data. **A new AI surface that reads user financial data MUST
  add this check** and serve a deterministic fallback. The flag is set by
  the admin from `/admin/users` (audited `admin.ai_opt_out.toggle`) after an
  emailed request; pre-existing Gateway/KV cached outputs may serve until
  they expire (≤7 days).
- **User isolation in Vectorize is mandatory.** Every `env.VECTORIZE.query()` call
  MUST include `filter: { userId: { $eq: userId } }` (or `$in` over verified
  household member ids). There is no row-level security in Vectorize — the
  filter is the only thing separating users. Pinned by behavioral tests
  (`__tests__/lib/ai/embeddings.test.ts`) asserting every query carries the
  filter and opted-out ids are dropped pre-query (audit 2026-07-01 AI-2).
  Since the 2026-07-14 index split this holds with NO exceptions: content
  search moved to `VECTORIZE_CONTENT` (compound-content), so a query on
  `VECTORIZE` without a userId filter is always a defect.
- **Metadata filters only match vectors covered by a METADATA INDEX
  (2026-07-14 incident).** Vectorize v2 filtered queries return ZERO matches
  for properties without a `create-metadata-index` — and vectors upserted
  BEFORE an index existed stay unfilterable until re-upserted. The account had
  no metadata indexes at all, so every filtered query (transaction search on
  `userId`, content search on `type`) silently returned empty since launch.
  Indexes on `userId` + `type` created 2026-07-14 (`wrangler vectorize
  list-metadata-index compound-embeddings` to verify); content re-upserted
  same day; transactions re-upserted by the nightly `vectorize-backfill` cron
  (its KV completion flag was reset — ~500 txns/night until done). Filtering
  on ANY new metadata property requires creating its index FIRST, then
  re-upserting existing vectors — a filter alone is a review defect.
  Current index inventory (2026-07-14): `compound-embeddings[-dev]` carry
  `userId` + `type` + `budgetMethod` (the `budgetMethod` one was MISSING while
  `searchTransactions` filtered on it — the method-scoped query leg silently
  returned empty and the unfiltered fallback masked it; created 2026-07-14,
  activates progressively as the nightly backfill re-upserts);
  `compound-content[-dev]` carry `type` (created before any vectors).
- **Account deletion purges the user's transaction embeddings.** The
  `delete-ai-embeddings` workflow step collects the user's transaction ids
  before the D1 wipe and calls `deleteTransactionEmbeddings` (best-effort —
  a Vectorize failure logs, never blocks deletion). Detail:
  [specs/data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).
- **Transaction embeddings carry method context (Gap 9).** The vector id is the
  ledger `transactions.id`; metadata is `{ userId, type:'transaction', merchant,
  category, amount, date }` plus, when known, `budgetMethod` /
  `bucketOrCategory` / `methodSpecificId` resolved by
  `resolveTransactionMappings` ([lib/budget-methods/mapping.ts](../lib/budget-methods/mapping.ts)).
  Null method fields are OMITTED (Vectorize rejects null metadata) — the
  search-side fallback finds them. Write paths: the Plaid sync upsert
  (fire-and-forget, never blocks sync), `refreshTransactionEmbeddings` after
  every mapping write (manual pill routes, the three AI mapping passes,
  override-recat), the durable full-history re-index after a method change or
  restore (Gap 11: `lib/budget-methods/reindex.ts` — `vectorize_reindex_user`
  on PLAID_QUEUE, ≤50 rows/delivery with an id cursor, self-re-enqueuing, KV
  progress key `vectorize_reindex_progress:<userId>` deleted on completion,
  `vectorize_reindex_completed` metric; replaced the inline 90-day
  `reindexRecentTransactionEmbeddings`), and the one-time nightly backfill
  (`src/workers/cron/vectorize-backfill.ts`, ≤500 txns/run, KV completion flag
  `vectorize_method_backfill_complete`). Plaid removals delete the vectors.
- **Semantic transaction search is method-scoped with an unmapped fallback.**
  `searchTransactions` (lib/ai/embeddings.ts) runs a method-filtered query
  merged with an unfiltered same-user query — method-scoped hits rank first,
  unmapped/new transactions stay findable, and zero method-scoped hits degrade
  to the user's full results rather than empty. Consumer search scopes to the
  CALLER's resolved method; the coach mirror scopes to the CLIENT's. The
  history note: the original (method-blind) pipeline was deleted 2026-05-28
  (commit 45d44bb3) while the docs still listed it live; it was rebuilt
  method-aware 2026-06-11 — vectors from the gap window are restored by the
  backfill cron.
- **Smart transaction search pipeline (2026-07-14,
  [lib/search/transactions-smart.ts](../lib/search/transactions-smart.ts)).**
  Both search routes run the query through intent parsing FIRST — transaction
  queries are mostly filters in disguise, and embeddings are terrible at
  numbers/dates/negation:
  - `parseTxnQueryDeterministic` ([lib/search/txn-query-intent.ts](../lib/search/txn-query-intent.ts))
    extracts date ranges / amount bounds (ABSOLUTE cents) / direction
    (Plaid sign: positive amount = money out) / merchant tokens — always
    runs, zero cost, and is the full experience for AI-opted-out users.
  - `parseTxnQueryAi` upgrades the parse via `llama-3.1-8b-instruct-fast`
    under `withAiBudget` (feature `txn_search_intent`) — only the QUERY
    string reaches the model, but callers still skip it for opted-out users;
    any failure falls back to the deterministic parse.
  - The EXACT leg runs the constraints + keyword LIKE as ledger SQL (source
    of truth for numbers/dates; hits carry pinned `score: 1`); the SEMANTIC
    leg sends only the fuzzy remainder to `searchTransactions` and is
    POST-FILTERED by the constraints (`hitMatchesIntent`). Merge order:
    semantic first, exact extras by recency (`mergeLegs`).
  - Best-effort RERANK via `@cf/baai/bge-reranker-base`
    (`txn_search_rerank`) — order-only, opt-out-gated (it sees transaction
    text), fail-open to merge order.
  - Wire contract: response gains optional `intent` + per-hit
    `source: semantic|exact|both` (`transactionSearchIntentSchema` — additive,
    older mobile builds unaffected). The coach mirror gates ALL model calls on
    the CLIENT's opt-out (the client's data is what reaches the models).
  - The embedded text is v2 as of 2026-07-14 (raw descriptor + method bucket
    + human month-year); full index re-embedded same day via
    `POST /api/jobs/vectorize-backfill`.
  - **Fast mode:** body `fast: true` skips the LLM intent upgrade + rerank
    (deterministic-only) — clients race fast+full requests and swap in the
    full result. Results are never wrong, only less refined.
- **OmniSearch (2026-07-14, [components/app/OmniSearch.tsx](../components/app/OmniSearch.tsx)).**
  Cmd/Ctrl+K palette in the portal utility bar (desktop-only trigger):
  question-form input ranks "Ask Compound" first, otherwise transaction
  search; both are pure NAVIGATION (`/app/ask?q=` prefills the draft — the
  user still presses send, no model call from a navigation; `/app/transactions?q=`
  feeds the smart-search panel), plus fuzzy quick-links to portal pages. The
  palette itself never calls a model.
- **Ask Compound is retrieval-grounded (2026-07-14).** `answerQuestion` runs
  `smartTransactionSearch` on the question (fast mode — classify already
  spent the LLM budget; one embedding + Vectorize/SQL) in PARALLEL with the
  classified data-slice fetches, and appends the top 8 hits to the answer
  prompt as "Matching transactions". Best-effort: retrieval failure never
  blocks the answer. This is what lets Ask cite actual purchases instead of
  only aggregates.
- **AI feedback loop (2026-07-14).** `POST /api/feedback`
  ({surface: txn_search|blog_answer|ask, verdict: up|down, context ≤200})
  writes the `feedback.<surface>` Analytics Engine metric (label1=verdict,
  label2=truncated context, value2=1 for up) — deliberately NO user id and
  no D1 row; it tunes aggregate quality, not individuals. Auth'd, 30/min.
  Threshold/prompt changes should cite this data.
- **Help center is searchable (2026-07-14).** `POST /api/jobs/index-help`
  (bearer JOBS_TRIGGER_SECRET) renders app/(main)/help/_articles.tsx bodies
  to text and indexes them via the SAME chunked pipeline as posts (type
  `resource`, documentId `help-<slug>`, slug `help/<slug>` — search UIs
  href help/ slugs as `/${slug}`, not `/blog/${slug}`). Re-run manually
  after editing the help catalog; idempotent.
- **Every AI call has a deterministic fallback.** An AI call MUST NEVER block page
  render or a critical path. On model failure, show a templated message.
  - **Batch categorization retries once uncached, then degrades quietly.**
    `runBatch` (`lib/ai/categorize.ts`) and `runMappingBatch`
    (`lib/budget-methods/categorize-shared.ts`) both retry ONCE with the gateway
    cache bypassed (`cacheTtlSec: 0`, charging one extra `recordAiCalls`) when the
    model response is empty/truncated/unparseable — an empty response or a poisoned
    cache entry is the common transient cause, not a code bug. If the retry also
    fails, the batch's rows fall back to `category: null` (uncategorized — later
    picked up by rules / lazy recategorization) and it is logged at **`log.warn`,
    not `log.error`** so this designed, fully-handled degradation does NOT forward
    to Sentry as an Issue (`log.error` forwards; `warn` is tail-only — see
    [lib/log.ts](../lib/log.ts)). Watch the `plaid.categorize.*` metrics for the
    rate. Never raise this back to `error` without a real unhandled failure.
  - **The model's "cleaned" merchant name is guard-verified before it becomes
    the display name (2026-07-13).** `runBatch` writes the model's `merchant`
    string into `merchant_name_normalized` (via the sync upsert), which every
    surface prefers for display — and an 8B model occasionally hallucinates
    the cleanup (`WCI*ACESOLIDWASTE` → "Idwaste", a mid-word slice, labeled a
    trash-collection bill "Idwaste" app-wide). `isCredibleMerchantCleanup`
    ([lib/merchants/clean-name-guard.ts](../lib/merchants/clean-name-guard.ts))
    accepts the proposed name only when its squashed form occurs in the raw
    descriptor at a TOKEN BOUNDARY ("Amazon" from `AMAZON.COM*1A2B3` ✓,
    "Ace Solid Waste" from `WCI*ACESOLIDWASTE` ✓, "Idwaste" ✗ → raw name
    kept). Deliberate trade-off: pure brand expansions ("MSFT*XBOX" →
    "Microsoft") are rejected too — indistinguishable from hallucination by
    construction, and Enrich's `cleanMerchantName` (real entity data) is the
    sanctioned source of brand names; the AI pass only runs for merchants
    Enrich hasn't classified. Pinned by
    [__tests__/lib/merchant-clean-name-guard.test.ts](../__tests__/lib/merchant-clean-name-guard.test.ts).
- **Text-mode `AI.run` responses are read via `aiResponseText()`**
  ([lib/ai/response-text.ts](../lib/ai/response-text.ts)) — never a bare
  `(out.response ?? "").trim()`. Workers AI pre-parses model output that is
  pure valid JSON into an object/array in `response` (the same runtime quirk
  the two categorizer parsers already handle shape-tolerantly), so on a
  JSON-instructed prompt the model's SUCCESS case arrives as a non-string
  and `.trim()` throws — the 2026-07-13 `reengagement_failed` consumer
  error, which silently downgraded every compliant method-aware
  re-engagement generation to fallback copy. The helper passes strings
  through, re-serializes objects/arrays (so `extractJsonObject`-style
  callers round-trip to the same value), and maps nullish to `""`. The two
  batch categorizers (`lib/ai/categorize.ts`,
  `lib/budget-methods/categorize-shared.ts`) keep their own multi-shape
  parsers, and reasoning-model surfaces (Ask answer, session brief/prep)
  read `choices[0].message.content` (OpenAI-compat `string|null`) — both
  fine. A new text-mode `AI.run` call site that reads `response` without
  the helper is a review defect. Pinned by
  [__tests__/lib/ai/response-text.test.ts](../__tests__/lib/ai/response-text.test.ts).
- **Privacy.** Financial data stays inside Cloudflare's network. Session notes are
  encrypted at rest before any AI summary is stored.
- **Only the documented surfaces are wired.** The table below is the source of
  truth. Anything not listed is NOT wired. Four orphan modules
  (`spending-summary.ts`, `tax-suggest.ts`, `session-summary.ts`,
  `session-note-summary.ts`) and Financial Q&A (`financial-qa.ts` + `/api/chat/
  financial`) were DELETED 2026-06-01 — do not resurrect them by name.
- **Cost guards are layered and fail OPEN.** Background/shared surfaces run under
  the global daily breaker (`withAiBudget`, `AI_DAILY_CALL_CAP`) — or, for
  transaction-embedding upsert + semantic search
  ([lib/ai/embeddings.ts](../lib/ai/embeddings.ts)), the SAME breaker via the
  lower-level `aiBudgetExhausted()` / `recordAiCalls()` primitives plus a
  per-sync embed cap `AI_EMBED_MAX_PER_SYNC` (2026-07-08); interactive
  per-user surfaces (Ask) additionally run under the per-user daily gate
  (`withUserBudget` / `userBudgetExhausted`, `AI_USER_DAILY_CALL_CAP` default 50)
  — both in [lib/ai/budget.ts](../lib/ai/budget.ts). **The GLOBAL counter
  (`ai:calls:<date>`) is an atomic D1 `ops_counters` row** (compound-core,
  migration 0134, [lib/ops-counters.ts](../lib/ops-counters.ts); moved
  2026-07-10 off a racy KV get-then-put that silently undercounted under
  concurrent callers sharing the one global key) — **the PER-USER counter
  (`ai:user:<userId>:<date>`) stays on KV**, since its cardinality is per-user
  and never contends the way one shared global key does. A tripped gate
  serves the feature's deterministic fallback; an unavailable D1/KV store
  never blocks the call (fail-open unchanged).
  New Claude-tier features pin their Workers-AI model IDs in
  [lib/ai/models.ts](../lib/ai/models.ts) (reasoning/summarize/classify roles);
  pre-existing features keep their per-feature `MODEL` constants.
  **Breaker coverage is complete as of 2026-07-10:** three previously-unguarded
  single-call surfaces now run under `withAiBudget` — winback day-7
  ([src/workers/cron/winback.ts](../src/workers/cron/winback.ts), which
  previously bypassed the AI Gateway entirely and now also carries
  `aiRunGatewayOpts("winback_day7", 86400)`), monthly-report's `aiOneSentence`
  ([lib/reports/monthly.ts](../lib/reports/monthly.ts)), and nudge's subject
  generator ([src/workers/cron/nudge.ts](../src/workers/cron/nudge.ts)) — the
  latter two were already gateway-routed and only gained the breaker. A new
  unguarded `ai.run`/`env.AI.run` call site is a review defect. (2026-07-16:
  Sanity content indexing `indexSanityContent` gained the missing
  `aiBudgetExhausted` check — it previously recorded calls but never gated.)
- **Master kill switch `AI_ENABLED` (2026-07-16).** `aiDisabled(env)` in
  [lib/ai/budget.ts](../lib/ai/budget.ts) — default ON; only an EXPLICIT
  falsey value ("false"/"0"/"no"/"off") disables. Checked at the top of
  `aiBudgetExhausted`, BEFORE the DB fail-open, so it works even without
  DB_CORE and every surface behind the breaker (all of them — see above)
  serves its deterministic fallback with zero model calls and zero counter
  bumps. Reads the env binding first (the consumer worker has no
  `process.env`), then `process.env`. **Set "false" on BOTH dev workers**
  (wrangler.jsonc + wrangler.consumer.jsonc dev blocks, 2026-07-16 — deployed
  dev bills no Workers-AI inference); prod is "true" on both. Flip the values
  together, same rule as `PLAID_RECURRING_ENABLED`. This disables INFERENCE
  only; since the query embedding is itself inference, semantic search skips
  its vector leg while disabled (transaction search still returns its
  keyword/exact hits, blog search renders its empty state).
- **AI Gateway caching is EXACT-match, not semantic (clarified 2026-07-10).**
  The gateway caches on a hash of the entire request body — any change to a
  batched prompt (one new transaction joining a 20-row mapping batch) is a
  full cache miss, never a partial hit. Don't design prompts assuming fuzzy
  reuse. This is why the per-method mappers carry a **negative cache**
  (2026-07-10): `recentlyFailedMapIds`/`recordFailedMapIds` in
  [lib/budget-methods/categorize-shared.ts](../lib/budget-methods/categorize-shared.ts)
  (KV `mapfail:<method>:<writerId>`, 48h TTL, ≤2 KV ops per mapping pass)
  keep below-confidence transactions out of the next batch instead of
  re-billing them on every dashboard view; only recorded when the AI pass
  genuinely ran (`aiRan`) so a transient batch failure never poisons it, and
  keyed on writerId (not ownerId) so concurrent household fan-out doesn't race.
  The custom method's coach-override re-judgment (`recategorizeRecentTransactions`)
  deliberately bypasses it — a bucket-set change re-judges immediately.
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
| Weekly spending insight | `llama-3.1-8b-instruct-fast` | Dashboard — **method-routed** via `generateSpendingSummary` (`lib/ai/summaries/`); method-neutral fallback `lib/ai/insights.ts` | KV 7d |
| Forecast narrative | `llama-3.1-8b-instruct-fast` | `/app/forecast` low weeks | KV 7d |
| Anomaly narration | `llama-3.1-8b-instruct-fast` | Notification + email — **method-routed** via `generateAnomalyNarration` (`lib/ai/summaries/`); neutral fallback `lib/ai/anomaly-narration.ts` | No |
| Re-engagement email copy | `llama-3.1-8b-instruct-fast` | Email queue consumer — **method-routed** via `generateReengagement` (`lib/ai/summaries/`); neutral fallback `lib/ai/reengage.ts` | KV per (user, week) 2d |
| Coach session prep | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `POST /api/coach/clients/[id]/session-prep` slide-over — **method-routed** via `generateSessionPrep` (`lib/ai/summaries/`) | KV 4h per (client, month) |
| Zero-based transaction mapping | `llama-3.1-8b-instruct-fast` (guided JSON) | Lazy on `GET /api/zero-based/summary` | Gateway 7d |
| 50/30/20 bucket mapping | `llama-3.1-8b-instruct-fast` (guided JSON) | Lazy on `GET /api/fifty-thirty-twenty/summary` | Gateway 7d |
| Budget-health narrative | `llama-3.2-3b-instruct` | **Lazy** on first health-score read (`lib/ai/health-narrative.ts`) | DB per user/week |
| Mid-month nudge subject | `llama-3.2-3b-instruct` | Nudge cron → email | No |
| Monthly report narrative | `llama-3.1-8b-instruct-fast` | Monthly-report cron → email + `/app/reports` | No |
| Coach session brief | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `/coach/clients/[id]` | KV 4h |
| Session note summary | `gemma-4-26b-a4b-it` (`AI_MODELS.summarize`) | `GET /api/coach/clients/[clientId]/notes/[noteId]/summary` → notes page callout | KV 24h per (coach, note) |
| Coach bulk outreach personalization | `gemma-4-26b-a4b-it` (`AI_MODELS.summarize`) | `/coach/outreach` | No |
| Receipt extraction (vision OCR + PDF text) | Images: `llama-4-scout-17b-16e-instruct` (multimodal `messages` + base64 data URL — a top-level `image` field is silently IGNORED and Scout hallucinates) → fallback `llama-3.2-11b-vision-instruct` (legacy `{prompt, image}` shape; ladder ≤2 attempts each, temp 0, max_tokens 1000, strict JSON + zod). PDFs pick ONE modality upfront (2026-07-15 cost pass): text layer via `unpdf` (layout-aware lines, consumer-only `src/workers/pdf-text.ts` — pdf.js blows the main worker's 10 MiB limit; pdf.js DETACHES the buffer, so the extractor gets a COPY) → `pricedItemLineCount ≥ 2` routes to the text model (Scout ONLY — the 8B fallback was removed: unreliable amounts, loops to max_tokens) else straight to RASTER→vision (zero wasted text calls): Browser Rendering screenshots a pdf.js render of up to 2 pages (`rasterizePdfFirstPage`; pdf.js worker preloaded as a script tag — opaque-origin page, fetch()/cross-origin Worker() both fail; a render failure must NOT plant the ready marker or a blank page gets screenshotted; `pdf_raster_debug` /content post-mortem logs in-page errors on timeout). Item amounts are arithmetic-gated (`itemsSumPlausible`) with one corrective-feedback retry; summary rows (subtotal/tax/tip/total/credit) are name-filtered from items before the gate; items that never pass are STRIPPED (header facts still land) | PLUS-GATED (2026-07-15: capture free, extraction Plus — non-Plus uploads insert status NULL + skip dispatch; re-scan 402s `plus_required`). Upload/re-scan routes mark `pending` + POST the consumer's `/__run-receipt-extract`, which enqueues a `receipt_extract` FANOUT-QUEUE message (never `waitUntil` — the runtime killed the long ladder silently); manual re-scan `POST /api/attachments/[id]/extract` (10/hr/user) — `lib/transactions/receipt-extract.ts`. Gateway-routed (`feature: receipt-extract`, cache off) for dashboard observability | No model cache; the EXTRACTION persists on the `transaction_attachments`/`receipt_inbox` row (0138/0139); split/category suggestions are derived at read time by pure math (`computeReceiptSuggestions`, unit-tested) |
| Ask Compound — classify | `qwen3-30b-a3b-fp8` (`AI_MODELS.classify`) | `POST /api/ask` step 1 (`lib/ai/ask.ts`) | KV 1h per sha256(question + sorted category names) |
| Ask Compound — answer | `gpt-oss-120b` (`AI_MODELS.reasoning`) | `POST /api/ask` step 2 → `/app/ask` + mobile `ask.tsx` | No (per-user gated) |
| Semantic transaction search | `bge-base-en-v1.5` + Vectorize | "Smart matches" panel on `/app/transactions` (`POST /api/app/transactions/search`) + coach mirror (`POST /api/coach/clients/[id]/transactions/search`) | Vectorize index; embed text gateway-cached 30d |
| Sanity content search | `bge-base-en-v1.5` + Vectorize | Blog search box on `/blog` (`GET /api/search` — PUBLIC, no auth; 60/min/IP KV rate limit + 200-char query cap) | Vectorize index; query embed gateway-cached 30d; KV response cache 1h (2026-07-16) |
| Teen budget summary | `llama-3.1-8b-instruct-fast` | Family share link | KV 1mo |

**Receipt-extraction specifics (2026-07-15):** budget feature
`receipt-extract`, accounted at 2 calls per run (the model ladder). Opt-out
is checked for BOTH the uploader AND the transaction owner (either flag →
status `skipped_opt_out`; receipts remain plain attachments — the
deterministic fallback). PDFs and non-receipt images → `unsupported`.
**Suggestions only, never auto-applied** — the split and category offers
require an explicit user tap (manual always wins), which is also why a
receipt-driven PER-TRANSACTION category suggestion is permitted for
"everything-store" merchants that must never get blanket automap rules
(the receipt says what THIS purchase was). Full behavior:
[transactions-and-categorization.md](transactions-and-categorization.md)
§Receipt attachments.

**Content-search specifics (2026-07-14):** content lives in its own
`compound-content` index (`VECTORIZE_CONTENT`, main worker only; helper
`requireContentIndex` throws when unbound — never fall back to the
transaction index, and never write user data to the content index).
`searchContent` runs under the AI budget breaker like every other surface
(it is the only UNAUTHENTICATED `ai.run` path — past the daily ceiling it
returns `[]`, which `BlogSearch` renders as a graceful empty state). The
relevance cutoff is `score > 0.52` with the route capping results at 8 —
calibrated empirically against the live compound-content index (correct
keyword matches ~0.58, e.g. "envelope" → the budgeting-methods post;
irrelevant queries top out ~0.50; full sentences 0.70+, where broad queries
score nearly the whole corpus above any floor — hence the topK cap). Scores
are INDEX-SIZE-SENSITIVE (the same query scored ~0.47/0.41 on the big shared
index pre-split) — re-calibrate on any embedding-model change or material
corpus growth; the bge query-instruction prefix was tested and REJECTED (it
lowers scores for this corpus — don't add it). The original 0.6 cutoff
returned zero results for exact-topic single-word searches. Migration note:
the 18 pre-split content vectors were copied verbatim into compound-content
on 2026-07-14; their stale twins in compound-embeddings served the
PRE-deploy worker and were deleted the same day (mutation 4a7a2c9f).

**Content chunking + snippets + answers (2026-07-14, same-day follow-up):**
- **Chunked vectors:** `indexSanityContent` embeds one vector PER ~1.1k-char
  chunk (`chunkContentText`, sentence-boundary, one-sentence overlap, ≤40
  chunks/doc; ids `${docId}#${i}`, each chunk prefixed with title+tags) —
  pre-chunking, `body.slice(0, 2000)` made ~85% of a long post unsearchable.
  Re-index blind-deletes the stale tail + the legacy bare-docId vector;
  `deleteSanityContent` expands to all possible chunk ids (absent-id deletes
  are free). Pinned by `__tests__/lib/ai/content-chunking.test.ts`.
- **`searchContent`** dedups chunk hits to documents (best chunk wins),
  carries the winning chunk's ≤300-char `snippet` (shows WHY it matched),
  and reranks doc-best results via `@cf/baai/bge-reranker-base`
  (order-only, budget-guarded, fail-open to cosine order) — routed through
  the AI Gateway via `aiRunGatewayOpts("content_rerank", 0)` (2026-07-16;
  ttl 0 since a rerank result varies per query — the point is analytics
  tagging, not caching), matching every other `ai.run` call site.
- **`GET /api/search` response cache (2026-07-16).** Public, unauthenticated,
  search-as-you-type (350ms client debounce) — every request that reaches
  `searchContent` runs a query embedding + (3+ results) a reranker call, so
  an uncached hot query re-spends both on every near-duplicate keystroke.
  KV-cached (`content_search:<tier>:<sha256(normalized query)>`, 1h TTL —
  content only changes via the Sanity webhook, so an hour of staleness is
  low-stakes; don't extend it). Normalization (trim + lowercase + collapse
  whitespace) is for the cache key ONLY, never mutates the query sent to
  `searchContent`. Tier is part of the key (results carry a tier-derived
  `locked` flag) — resolve `resolveContentTier` BEFORE checking the cache,
  not before. Only a non-empty result set is cached (mirrors
  `/api/search/answer`'s `body.answer || body.sources.length > 0` guard) —
  an empty/budget-exhausted response is never pinned as "no results" for an
  hour. `writeMetric("marketing.content_search")` fires on EVERY request,
  cache hit or miss — the query-mining metric must not lose a data point to
  the cache. Fail-open on any KV error. Pinned by
  `__tests__/app/api/search-route.test.ts`.
- **`indexSanityContent` publish-hash skip (2026-07-16).** Sanity fires the
  webhook on every create/update, including metadata-only edits and no-op
  republishes — before this, EVERY publish re-embedded every chunk
  regardless of whether anything indexed actually changed. A sha256 hash
  over everything that lands in the index for the document (chunk texts +
  type/title/slug/tags/isPremium/tier — `chunk`/`indexedAt` excluded as
  derived/incidental) is compared against the stored KV hash
  (`sanity_index_hash:<documentId>`, no expiration); a match logs
  `content_index_skipped_unchanged` and returns with ZERO model calls and
  ZERO Vectorize writes. The new hash is stored only AFTER a successful
  upsert (a failed run must never be mistaken for "already indexed" on
  retry). Vectorize can't do metadata-only updates, so any real change to an
  indexed field still produces a different hash and re-embeds correctly —
  this is intentional, not a gap. `deleteSanityContent` also deletes the
  hash key, so a delete→republish of the same `documentId` always
  re-indexes even with byte-identical content. Fail-open: a KV read error is
  treated as "no stored hash" (re-indexes, never blocks or throws). Pinned
  by `__tests__/lib/ai/content-index-publish-hash.test.ts`.
- **`POST /api/search/answer`** — public "ask the blog" RAG: top snippets →
  `llama-3.1-8b-instruct-fast` grounded-ONLY answer (≤110 words, plain text,
  `NOT_COVERED` sentinel → `answer: null`; reject-guard on runaway/AI-isms),
  sources limited to the caller's tier (shared `resolveContentTier`,
  [lib/search/content-tier.ts](../lib/search/content-tier.ts)). Guards:
  10/min/IP KV rate limit, 24h KV answer cache
  (`blog_answer:<tier>:<sha256>`), `withAiBudget("blog_answer")` → null
  answer. UI: BlogSearch fires it ONLY on Enter / the Ask button — never per
  keystroke.
- **Query mining:** every `/api/search` call writes the
  `marketing.content_search` metric (label1 = query ≤64 chars, value2 =
  result count — value2=0 rows are the content-gap pipeline); the answer
  route writes `marketing.blog_answer`. Anonymous marketing surface — no
  user id is ever attached.

## Method-aware summaries (`lib/ai/summaries/` — Sprint 3)

Four AI surfaces — spending summary, coach session prep, anomaly narration,
re-engagement email — are routed by the client's resolved budget method
(`resolveClientBudgetMethod`). Feature code calls ONLY the public API in
`lib/ai/summaries/index.ts` (`generateSessionPrep`, `generateSpendingSummary`,
`generateAnomalyNarration`, `generateReengagement`); the router dispatches to
`lib/ai/summaries/<method>/{session-prep,spending-summary,anomaly-narration,re-engagement}.ts`.
Rules:

- **Adding a method = adding a folder** with the four standard generators and
  registering it in `router.ts`. All four methods are registered as of
  Sprint 4 (custom: `lib/ai/summaries/custom/`, which prompts with the
  client's SNAPSHOT bucket names + descriptions + examples and references
  buckets by their coach-given names — a bucket with no description/examples
  is named but never interpreted). A method without generators raises
  `MethodNotImplementedError` — surfaced as the generic "Unable to generate"
  state, never a raw error.
- **AI failures are Sentry-grouped per METHOD, not per stack (Gap 7).**
  `lib/ai/summaries/index.ts` and the session-prep route log failures with
  `fingerprint: ['ai_summary_failure', method]` (and
  `['method_not_implemented', method]`), so a Plan Ahead prompt regression
  surfaces separately from a zero-based one. The per-method categorizers
  additionally emit `['ai_confidence_degradation', method]` when a mapping
  pass of ≥10 candidates writes zero mappings AND the model actually ran
  (systemic prompt failure, not individual hard transactions). Each
  `mapTransactions*` mapper returns `{ results, aiRan }`; the alert is gated
  on `aiRan` so a budget-exhausted skip (`budget_exhausted_skip` warn) or a
  total batch failure (already logged as `batch_failed`) does not masquerade
  as confidence degradation — degradation means "ran but nothing cleared the
  threshold." **Envelope refinement (2026-06-22):** the envelope mapper also
  returns a `stats` breakdown (`mapped`/`none`/`belowThreshold`/`invalidId`/
  `missing`) and fires the alert ONLY when the rejected picks
  (`belowThreshold + invalidId`) are at least half the attempted rows — i.e.
  the model TRIED to map and we discarded its picks. A batch the model
  confidently abstained on (sparse envelopes → all `"none"`) is benign and
  stays quiet; the old count-only rule false-fired on it (the 2026-06-22
  envelope incident). The `fingerprint` log field is honored by
  both the consumer-worker capture path and `/__sentry-forward`
  (specs/budget-methods.md §Error states).
- **Output shapes are method-agnostic** (`SessionPrepOutput` etc. in
  `shared/types.ts`); method-specific styling lives in each method's prompt,
  which includes negative examples so one method's output never borrows
  another's vocabulary.
- **Method = null falls back to the method-neutral generators**
  (`lib/ai/{insights,anomaly-narration,reengage}.ts`) so users without a
  budget setup keep the pre-Sprint-3 experience; anomaly + re-engagement also
  degrade there on any routing failure (they must always deliver copy).
- **Any UI showing a method-routed summary shows a method badge** — the
  session-prep response carries `method` and the slide-over renders it.

## Edge cases & rationale

- **The live "weekly spending insight" entry point is `generateSpendingSummary`
  (`lib/ai/summaries/`)**, with `lib/ai/insights.ts` (`generateInsight`) as the
  method-neutral generator — NOT the long-deleted `spending-summary.ts`.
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
- **Weekly insight carries the method badge (2026-06-12).** The card was already
  method-routed (summaries router); the `/api/insights/latest` cached payload now
  carries optional `methodName` and both clients render "Framed for your X
  budget" under the text — the standard method-badge rule for AI-generated UI.
  Payloads cached before the field simply omit it for the rest of their week.
- **Empty-data insights MUST NOT call the model (2026-06-18).** The weekly/onboarding
  insight prompt instructs the model to cite a *specific number*, so with no
  spending history it FABRICATES plausible figures — a brand-new user saw "a
  bunch of numbers that aren't his". Guard at TWO levels: `generateInsight`
  returns null when `topCategories` is empty (covers the onboarding first-insight
  + the method-neutral path), and `/api/insights/latest` short-circuits to the
  deterministic `fallbackInsight` BEFORE `generateSpendingSummary` (covers the
  method-specific generators, which would hallucinate the same way). The fallback
  is never cached, so the real insight appears the moment transactions land. The
  `insightCacheKey` was bumped to `v2` to abandon entries poisoned before the
  guard (old keys expire on TTL).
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
- **Ask is method-aware (2026-06-12).** The answer prompt is prefixed with one
  deterministic method-context line (`methodContextLine` in lib/ai/ask.ts —
  resolved method + its key numbers via `getMethodPageContext`, budget-owner
  scoped) and the system message instructs method-vocabulary framing. The
  response carries optional `method`/`methodName`; web `AskClient` and the
  mobile ask screen render the method badge ("Based on your X budget") under
  each answer — the standard method-badge rule for AI-generated UI. The
  method line is NOT part of the classify cache key (classification doesn't
  depend on it); resolution failures degrade to the unframed prompt.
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
  modules; `response-text.ts` (normalizing `AI.run` response read — see
  Invariants); `index.ts` barrel (kept in sync — orphans removed)
- `env.AI` (Workers AI), `AI_GATEWAY_URL` (AI Gateway), `env.VECTORIZE`
  (`compound-embeddings`)
- `src/workers/cron/{weekly-score,nudge,monthly-report}.ts` — narrative crons
- `src/workers/queue-consumer.ts` — auto-categorization on sync

## Tests

- `__tests__/` AI suites (jest, not vitest); fallbacks asserted on model failure
