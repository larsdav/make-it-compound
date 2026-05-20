# AI Usage in Compound

Last updated: 2026-05-20

All AI calls route through Cloudflare AI Gateway at `AI_GATEWAY_URL` (see `lib/ai/gateway.ts`), which provides semantic caching (40–60% cost reduction), rate limiting, and per-feature analytics. Workers AI calls use the `env.AI` binding directly (also proxied through the gateway dashboard).

---

## Feature Map

### 1. Transaction Auto-Categorization
**File:** `lib/ai/categorize.ts`  
**Model:** `@cf/meta/llama-3.2-3b-instruct` (Workers AI)  
**Where:** Runs in the Plaid Queue consumer worker on every new transaction before D1 upsert  
**What it does:** Given a batch of up to 20 transactions (merchant name, amount, Plaid category hint), assigns each to one of the user's own category names and cleans up the raw Plaid merchant string (e.g. `WHOLEFDS #421` → `Whole Foods`)  
**Why this model:** 3B is fast and cheap; categorization is a structured classification task that doesn't require reasoning  
**User-facing:** Not directly labelled — categories appear pre-filled when transactions sync  
**Caching:** None (each sync batch is unique). Fallback: leaves `category_id = null`, user can manually assign  
**Estimated cost:** ~$0.0001–0.0003 per batch of 20 (Workers AI Llama pricing); negligible at current scale  

---

### 2. Weekly Personalized Insight
**File:** `lib/ai/insights.ts`  
**Model:** `@cf/meta/llama-3.1-8b-instruct-fast` (Workers AI)  
**Where:** `GET /api/insights/latest` → `SpendingInsightCard` on dashboard  
**What it does:** Given the user's top 5 spending categories (last 30 days), monthly take-home, and "biggest financial stress" from onboarding, produces a single paragraph with a specific observation and one actionable suggestion  
**Why this model:** 8B-fast balances quality vs latency; insight needs enough nuance to be genuinely useful  
**User-facing:** Dashboard card labelled "This week's insight" — not currently badged as AI  
**Caching:** KV key `insight:{userId}:{isoWeek}`, TTL 8 days. Fires at most once per user per week.  
**Estimated cost:** ~$0.0002 per generation; at 1,000 active users = ~$0.80/week = ~$3.50/month  

---

### 3. Tax-Line Suggestions
**File:** `lib/ai/tax-suggest.ts`  
**Model:** `@cf/meta/llama-3.1-8b-instruct-fast` (Workers AI)  
**Where:** `GET /app/taxes` — called once per user, only for categories that have no `tax_line` set yet  
**What it does:** Given the user's category names (e.g. "Groceries", "Gym", "Home Office"), suggests which IRS Schedule A / common deduction bucket each maps to from a fixed list: `mortgage_interest`, `charitable`, `medical`, `state_taxes`, `business_expense`, `education`, `child_care`. Returns `null` for non-deductible.  
**Why:** Users don't know which of their spending buckets is deductible. Pre-filling the editor with sensible defaults reduces abandonment on the tax page.  
**User-facing:** Shown as "✨ Suggested: [Tax Line] — apply" in `TaxCategoryEditor.tsx`. Not labelled as AI currently.  
**Caching:** KV key `ai:tax-suggest:{userId}:{sha1(categoryNames)}`, TTL 30 days. Effectively cached forever per user unless they add/rename categories.  
**Estimated cost:** ~$0.0001 per call; fires once per user lifetime in practice  

---

### 4. Cash-Flow Forecast Narrative
**File:** `lib/ai/forecast-narrative.ts`  
**Model:** `@cf/meta/llama-3.1-8b-instruct-fast` (Workers AI)  
**Where:** `/app/forecast` page — only for weeks where projected balance goes negative ("Low" weeks), capped at 2 weeks per page render  
**What it does:** Given the bills landing in a low-balance week and the projected shortfall, produces one sentence explaining the squeeze and suggesting a specific bill to shift  
**Why:** A bare negative number is alarming but not actionable. The one-sentence narrative turns anxiety into a concrete suggestion.  
**User-facing:** Shown in a rose-tinted band below the week header. Not labelled as AI currently.  
**Caching:** KV key `ai:forecast:{userId}:{weekStart}:{billFingerprint}`, TTL 7 days  
**Estimated cost:** ~$0.00005 per sentence; at 200 low-week renders/day = ~$0.01/day = ~$0.30/month  

---

### 5. Spending Anomaly Narration
**File:** `lib/ai/anomaly-narration.ts`  
**Model:** `@cf/meta/llama-3.1-8b-instruct-fast` (Workers AI)  
**Where:** `lib/anomaly-spending.ts` → called from the Plaid queue worker after detecting a category ≥30% over 3-month average  
**What it does:** Turns a raw signal ("Entertainment up 47%") into a friendly one-sentence alert the user can read without feeling lectured  
**Why:** Templated alerts feel robotic and get dismissed. A natural-language version matches the app's motivational tone.  
**User-facing:** Delivered as an in-app notification + email alert. No explicit AI label.  
**Caching:** No cache — anomaly signals are one-shot  
**Estimated cost:** ~$0.00005 per narration; infrequent by design (only fires on genuine anomalies)  

---

### 6. Re-engagement Email Copy
**File:** `lib/ai/reengage.ts`  
**Model:** `@cf/meta/llama-3.1-8b-instruct-fast` (Workers AI)  
**Where:** Email queue consumer when processing a `reengage` job  
**What it does:** Pulls the user's top spending category and any budget overruns from D1, then generates a personalised subject line, preview text, and headline that references their actual data (e.g. "You spent $340 on dining last month — your food budget could use a look")  
**Why:** Generic "we miss you" emails have low conversion. Personalized financial nudges referencing real numbers convert better and keep Plaid Items revenue-positive.  
**User-facing:** Email subject/preview/headline. User does not see AI attribution.  
**Caching:** KV key `ai:reengage:{userId}:{isoWeek}`, TTL 7 days  
**Estimated cost:** ~$0.0002 per email; fires only for churned/inactive users  

---

### 7. Session Note Summarization (Coach Platform)
**Files:** `lib/ai/session-note-summary.ts`, `lib/ai/session-summary.ts`  
**Model:** `@cf/meta/llama-3.1-8b-instruct-fast` (Workers AI)  
**Where:** Two paths:
- Short summary (1-2 sentences) for the session history list in the coach sidebar
- Longer summary (3-5 sentences) generated on save and stored alongside the encrypted note  
**What it does:** Distills a coach's free-text session note into a scannable recap  
**Privacy:** Note plaintext is never persisted; summary is encrypted at rest with AES-256-GCM, same key as the note. Admin cannot read coach notes.  
**User-facing:** Summary appears in the coach session history list. Labelled as auto-generated summary.  
**Caching:** Generated once on save; stored in DB  
**Estimated cost:** ~$0.0003 per note save (coach platform feature, low volume)  

---

### 8. Semantic Transaction Search
**Files:** `lib/ai/transaction-search.ts`, `lib/ai/embeddings.ts`  
**Models:**
- Embedding: `@cf/baai/bge-base-en-v1.5` (768-dim vectors, Workers AI)
- Vector store: Cloudflare Vectorize (`compound-embeddings` index)  
**Where:** Transaction search on `/app/transactions` (natural-language queries like "food last month", "amazon stuff")  
**What it does:** Converts the user's query to a 768-dim embedding, queries Vectorize filtered strictly by `userId` for isolation, returns matching transaction IDs with scores  
**Why:** Plaid merchant names (WHOLEFDS #421, SQ *PANDA EXPRESS) don't match natural-language queries. Vector search bridges the gap.  
**User-facing:** The search bar result — not explicitly labelled as AI/semantic  
**Caching:** No cache on queries; embeddings are upserted per transaction on sync  
**Estimated cost:** ~$0.000001 per embedding; ~$0.0000004 per Vectorize query. Effectively free at current scale.  

---

### 9. Sanity Content Search
**File:** `lib/ai/embeddings.ts` (`searchContent`, `indexSanityContent`)  
**Models:** Same as #8 — `@cf/baai/bge-base-en-v1.5` + Vectorize  
**Where:** Blog/resources search on the marketing site  
**What it does:** Indexes Sanity blog posts and resources as embeddings; semantic search returns results with a `locked` flag based on the requesting user's subscription tier  
**User-facing:** Search results — not labelled as AI  
**Caching:** No query cache; index is updated when Sanity content is published  
**Estimated cost:** Negligible  

---

### 10. Teen Budget Summary
**File:** `lib/ai/teen-summary.ts`  
**Model:** `@cf/meta/llama-3.1-8b-instruct-fast` (Workers AI)  
**Where:** `/share/[shareId]?view=teen` — the family budget share link in teen-friendly mode  
**What it does:** Turns family budget numbers into one sentence a 14-year-old can understand, without lecturing  
**User-facing:** Displayed at the top of the teen share view  
**Caching:** KV key `ai:teen-summary:{shareId}:{YYYY-MM}`, TTL one month  
**Estimated cost:** ~$0.00005 per generation; fires once per share link per month  

---

## Cost Summary

All figures assume Workers AI standard pricing (2026). The AI Gateway's semantic cache typically reduces actual spend by 40–60% beyond these estimates.

| Feature | Frequency | Est. cost/month @ 1k MAU |
|---|---|---|
| Weekly insights | 1×/user/week | ~$3.50 |
| Auto-categorization | Per sync batch | ~$5–15 (depends on Plaid volume) |
| Forecast narratives | Per low-week view | ~$0.30 |
| Tax suggestions | Once per user (cached) | <$0.10 |
| Anomaly narration | Per detected anomaly | <$0.50 |
| Re-engagement emails | Per churned user | <$0.50 |
| Session note summaries | Per coach save | <$1 (coach platform) |
| Search embeddings | Per transaction sync | ~$0.10 |
| **Total est.** | | **~$10–20/month** |

At 10k MAU the cost scales linearly for per-user features (insights, categorization) but sublinearly for cached features (tax suggestions, forecast). Estimate: **~$80–150/month at 10k MAU**, well inside the margin from a $12/month subscription.

---

## Where AI Should Be Surfaced as a Selling Point

Currently, most AI features are invisible to the user. These surfaces are strong candidates for a small "AI" badge or tooltip attribution:

| Feature | Current label | Recommended attribution |
|---|---|---|
| Dashboard insight card | "This week's insight" | Add "Powered by AI" chip below the heading |
| Tax line suggestions | "✨ Suggested" | Tooltip: "AI-suggested based on your category name" |
| Forecast low-week narrative | None | Small "AI" label tag in the rose band |
| Transaction search | Placeholder text only | "Search by meaning, not just keywords" subtext |

On the marketing home page, the feature list under "How It Works" could call out AI-powered categorization and insights as a differentiator — most budgeting apps in this price tier are rule-based, not AI-assisted.
