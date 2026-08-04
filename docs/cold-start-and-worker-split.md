# Cold starts & the webhook-worker split — analysis (deferred)

This note records a cold-start investigation and the conclusion **not** to split
the webhook routes into a separate Worker yet. It exists so the question isn't
re-litigated from scratch. Nothing here is built; the triggers for revisiting
are at the bottom.

## The actual question

"What's the cheapest way to keep cold starts near zero?" On Cloudflare Workers
there is no warm-pool lever to pull — an isolate can spin up on **any** colo and
starts in ~5 ms, so the classic Lambda "ping yourself every 5 min" trick doesn't
generalize across the edge and isn't where the cost is. On Workers the
cold-start cost is almost entirely **bundle parse/compile + top-level module
execution**. So the only real levers are:

1. Don't execute heavy module top-level code on the hot path (lazy `import()`
   defers *execution* — but NOT parse/compile, because it's all one bundle; V8
   compiles function bodies lazily on first call anyway).
2. Shrink the bundle by **removing** a dependency from the graph entirely
   (the only thing that reduces parse cost).

(A third lever landed 2026-08-01, for cache-hit requests specifically: skip
importing the NextServer bundle at all when a cached ISR/SSG entry can serve
the request — see the Addendum at the bottom. The two levers above remain the
only ones for requests that must actually render.)

## Hot-path audit (2026-06-03)

Traced the static import graph reachable on a cold dashboard request —
`middleware.ts` → root `app/layout.tsx` → `app/(app)/layout.tsx` →
`app/(app)/app/page.tsx`, plus the always-on `instrumentation.ts` and
`lib/log.ts`.

**Result: the hot paths are clean.**

- [middleware.ts](../middleware.ts) statically imports only the light
  `@supabase/ssr` `createServerClient`; everything expensive is lazy-`import()`ed
  inside the branch that needs it (maintenance KV read, `session-timeout`,
  subscription helpers, `@opennextjs/cloudflare` context).
- Neither layout imports Paddle/Plaid/Sanity. **Nothing under `app/(app)/**`
  imports those three libs at all.**
- The heavy SDK wrappers are correctly lazy: `getBillingProvider()`
  ([lib/billing/index.ts](../lib/billing/index.ts)) and `createPlaidClient()`
  ([lib/plaid.ts](../lib/plaid.ts)) are cached factories with no top-level client.
  The `@paddle/paddle-js` client SDK only loads on the `/checkout` overlay page
  and is not reachable from `/app/*` dashboard routes.
- One smell: [lib/sanity.ts](../lib/sanity.ts) instantiates the Sanity client at
  module top-level. It's **not** reachable from `/app/*` (only blog/marketing,
  which are edge-cacheable), so the cost is mostly masked. Low-priority tidy-up:
  convert to a `getClient()` cached factory like the billing/Plaid factories.

So the dashboard cold start does **not** pay Paddle/Plaid/Sanity top-level
execution cost today. It pays only a share of the *parse* cost of those SDKs,
and V8 compiles their untouched bodies lazily — second-order versus render CPU
(see [[perf-worker-cpu-bound]] in memory: wall ≈ cpu at all percentiles).

## Why "split the webhooks into their own worker" does NOT shrink the bundle

OpenNext bundles the **entire** Next app into one `.open-next/worker.js`. There
is no flag to peel routes off — a "split" means a hand-written standalone Worker
(like [src/workers/queue-consumer.ts](../src/workers/queue-consumer.ts)) with
Cloudflare routing specific URLs to it.

The naive version (move only the webhook routes) shrinks the main bundle by ~0,
because the same SDKs are imported by **interactive** routes that must stay in
the Next app:

| SDK | Webhook route | Also imported by (stays in main worker) |
|---|---|---|
| `@paddle/paddle-js` / `lib/billing` | `api/webhooks/paddle` | `api/billing/checkout`, `api/billing/portal`, `lib/billing/providers/paddle.ts`, `lib/lifecycle/deletion.ts` |
| `plaid` | `api/plaid/webhook` | `api/plaid/link-token/create`, `api/plaid/exchange`, `api/plaid/refresh-balance`, `app/(admin)/admin/orphaned-items/actions.ts`, `lib/lifecycle/deletion.ts` |

As long as one route in the Next app imports `lib/billing`, esbuild keeps the
Paddle SDK in `worker.js`. (Plaid is already duplicated into the consumer worker
via `lib/plaid/sync.ts`, so it's paid for twice today regardless.)

## The two real splits

### Split A — webhooks only (isolation, NOT cold-start)

Buys: a Paddle/Plaid/Resend webhook storm no longer competes with page renders;
webhook failures can't take down the app worker. Does **not** shrink the bundle
or improve dashboard cold start.

Shape: `src/workers/webhooks.ts` plain-`fetch` worker handling
`/api/webhooks/paddle`, `/api/plaid/webhook`, `/api/webhooks/resend` (handlers
lifted from the route files). Needs queue-producer bindings (`PLAID_QUEUE`,
`PADDLE_QUEUE` — these handlers only verify + enqueue), `DB_AUDIT` (the
`webhook_events` idempotency table), `KV_CACHE`, and the webhook secrets. Does
not need Vectorize/AI/R2/Workflows.

Routing is the fiddly part: the main worker claims the apex via
`custom_domain: true`, which grabs all hostname traffic. Carve paths out with
more-specific **route patterns** on the webhooks worker (path patterns aren't
allowed on `custom_domain`):

```jsonc
"routes": [
  { "pattern": "makeitcompound.com/api/webhooks/*",    "zone_name": "makeitcompound.com" },
  { "pattern": "makeitcompound.com/api/plaid/webhook", "zone_name": "makeitcompound.com" }
]
```

More-specific patterns win over the custom-domain catch-all. Note the Plaid
webhook is at `/api/plaid/webhook`, NOT under `/api/webhooks/`. Plus parallel
`dev.makeitcompound.com/...` routes, a third deploy step in CLAUDE.md, and
duplicating the secrets onto a third worker.

### Split B — full billing/banking worker (the real bundle-shrink)

To actually evict `lib/billing` (Paddle) + `plaid` (~250 KB SDK + transitive
deps) from the main worker, move **every** route + lib path in the table above
(checkout, portal, link-token, exchange, refresh-balance, the admin orphan
action) and refactor `lib/lifecycle/deletion.ts` + `lib/billing/providers/paddle.ts`
so the Next worker never statically reaches either SDK.

Blocker: those interactive routes authenticate via the Supabase **session
cookie**, which they get for free inside the Next app (`lib/auth/server.ts` →
`getUser()`). A standalone worker has no Next cookie plumbing — you'd
re-implement cookie parse + session verify there (lean on
[lib/auth/jwt-fast.ts](../lib/auth/jwt-fast.ts)), and the browser would call a
different origin/route. Multi-day refactor with its own security review.

## Decision

**Defer both splits.** The dashboard cold start doesn't pay the Paddle/Plaid
*execution* cost today, and the parse-cost share is second-order behind render
CPU. Split A is mis-sold as a cold-start fix (it won't move the bundle); Split B
is the only real shrink but is a multi-day auth refactor for a second-order win.

Keep the free wins already banked: lazy middleware imports, Smart Placement.

## Triggers to revisit

- **Measured** cold-start latency on a specific route shows the SDK parse share
  is material (not just theory) — then Split B, scoped to whichever SDK the data
  implicates.
- A webhook storm is observed contending with page renders on the main worker
  (tail/observability shows webhook invocations spiking main-worker CPU) — then
  Split A purely for isolation.
- Main worker bundle approaches the 10 MB CF limit (baseline today: 2.7 MB gzip)
  — then Split B as a size-relief valve.

Until one fires, this stays unbuilt. The one no-regret tidy-up independent of
all the above: convert [lib/sanity.ts](../lib/sanity.ts) to a lazy `getClient()`
factory.

## Addendum 2026-08-01 — cache interception enabled (marketing TTFB)

Live measurement (server-timing + `wrangler tail`) showed marketing HTML was
bimodal: ISR cache hits ≈ 26–54 ms of worker time, but renders and cold
isolates ≈ 1.0–2.0 s of pure CPU — and sparse traffic meant monitor probes and
real first visits hit the slow path constantly. Two changes shipped:

- **`enableCacheInterception: true`** in
  [open-next.config.ts](../open-next.config.ts). Cached ISR/SSG responses are
  served by the routing layer (R2 GET + tag-cache DO RPC) WITHOUT invoking the
  NextServer — and without even importing the server-functions bundle, so a
  cold isolate serving cached marketing pages pays a much smaller init than the
  full app. Middleware still runs first on every request (CSP/security headers
  stay fresh); stale entries serve immediately and re-render in the background
  via the DO queue instead of blocking the response.
- **Homepage Cache-Control unshadowed** in [next.config.ts](../next.config.ts):
  the shared `marketingCache` headers() rule (s-maxage=300) had been
  overwriting the homepage's `revalidate = 3600` since 2026-05-20; `/` now has
  its own `homeCache` (s-maxage=3600) matching the page's actual ISR window.

- **Root-path patch** ([scripts/patch-opennext.mjs](../scripts/patch-opennext.mjs),
  wired as `postinstall`). Interception worked for every route EXCEPT the bare
  `/`: upstream strips the trailing slash (`"/"` → `""`) and then defaults with
  `??`, which never substitutes for an empty string, so the homepage never
  matched the prerender manifest nor got a cache lookup. Two `??` → `||`. The
  cache key was verified against the live R2 bucket (the homepage entry is
  stored under `"/index"`, `sha256 = 3f750c64…`). Still unfixed upstream in
  `@opennextjs/aws` 4.1.0; delete the script once it lands there. A silently
  unapplied patch is invisible (correct, just slower), so
  `__tests__/build/opennext-root-interception.test.ts` fails CI if it stops
  applying. `patch-package` was NOT used: this tree can't resolve a new install
  (`@sanity/table` peer-conflicts with `sanity@6`), so adding it would force
  `--legacy-peer-deps` and a lockfile churn.

This partially satisfies the "measured cold-start latency" revisit trigger
above — the fix chosen was serving cached pages below the NextServer instead
of Split B's bundle shrink, which remains deferred.

**Measured 2026-08-01 (what is and isn't worth chasing next).** Tail latency is
COLD ISOLATES, not routing: 10 homepage samples all returned
`cf-placement: local-ORD`, and the slow ones showed high `cfWorker`
(1650–2190 ms), not high `cfEdge` — Smart Placement is exonerated. Warm numbers
are healthy (`/api/mobile/version` ≈ 120–150 ms; intercepted marketing pages
≈ 250–300 ms), and a 45 s idle gap did NOT go cold, so Split B still isn't
justified. Also checked and found already-optimal: the portal dashboard
(`Promise.all` + Suspense streaming), mobile (`PersistQueryClientProvider`
persistence + per-query `staleTime`), middleware excluding `/api/*`, `noModule`
polyfills, no render-blocking scripts, per-route JS chunks at 7–19 KB (the
704 KB/547 KB vendor chunks are Sanity Studio, only loaded at `/studio`), and
`/blog` at 22 KB gzip over the wire despite 134 KB raw.
