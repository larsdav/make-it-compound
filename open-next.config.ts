// default open-next.config.ts file created by @opennextjs/cloudflare
import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";
import doShardedTagCache from "@opennextjs/cloudflare/overrides/tag-cache/do-sharded-tag-cache";

export default defineCloudflareConfig({
	incrementalCache: r2IncrementalCache,
	// Serve cached ISR/SSG pages straight from the incremental cache WITHOUT
	// invoking the Next server (enabled 2026-08-01 — marketing TTFB fix).
	// Verified against the installed adapter source before enabling:
	//   - middleware.ts still runs in full on EVERY request (routing order is
	//     middleware → interception → NextServer), and middleware/next.config
	//     headers are re-applied over the cached entry, so the marketing CSP
	//     and security headers stay fresh on cache hits.
	//   - A STALE entry (past `revalidate`, not tag-invalidated) is served
	//     immediately and re-rendered in the BACKGROUND via the DO queue —
	//     previously a stale hit could pay a 1–2s blocking render.
	//   - Cache hit cost ≈ 1 R2 GET + 1 tag-cache DO RPC; misses (no entry,
	//     preview mode, next-action, tag-invalidated) fall through to the
	//     normal NextServer path unchanged.
	//   - MUST stay false if PPR/cacheComponents is ever enabled
	//     (next.config.ts pins cacheComponents: false).
	//   - The bare "/" needs scripts/patch-opennext.mjs (postinstall): an
	//     upstream @opennextjs/aws bug strips "/" to "" and then uses `??`,
	//     which never substitutes for an empty string, so the homepage alone
	//     would never be intercepted. Guarded by
	//     __tests__/build/opennext-root-interception.test.ts.
	enableCacheInterception: true,
	// ISR background-revalidation queue. Without this, `queue` defaults to
	// "dummy" whose send() throws "Dummy queue is not implemented" — every
	// stale ISR page (revalidate=N) logs "Failed to revalidate stale page …"
	// and NEVER refreshes, so marketing pages freeze at their last-rendered
	// (deploy-time) state (e.g. the SIGNUPS_ENABLED "coming soon" UI never
	// re-evaluates within its documented ≤1h window). do-queue routes
	// revalidation through the NEXT_CACHE_DO_QUEUE Durable Object (already
	// exported by the OpenNext build as DOQueueHandler), which fetches the
	// worker back through the WORKER_SELF_REFERENCE service binding. Both
	// bindings + the DO migration are declared in wrangler.jsonc (prod + dev).
	queue: doQueue,
	// Tag cache for ON-DEMAND revalidation (revalidatePath/revalidateTag).
	// Without a tagCache both calls are silent no-ops on OpenNext, so the
	// Sanity-publish webhook (/api/revalidate) couldn't refresh /blog within
	// the ISR window. doShardedTagCache (defaults: 4 shards) needs no table
	// bootstrap — the DOShardedTagCache class is exported by the OpenNext
	// build and bound as NEXT_TAG_CACHE_DO_SHARDED in wrangler.jsonc
	// (prod + dev, migration tag v2).
	tagCache: doShardedTagCache(),
});
