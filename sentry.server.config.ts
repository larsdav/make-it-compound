// Main-worker Sentry init — intentionally a no-op.
//
// The main worker runs on Cloudflare Workers via OpenNext. The right SDK
// for that runtime is @sentry/cloudflare, but it uses a withSentry()
// wrapper around the fetch handler instead of an init() call from a
// config file — and OpenNext owns the worker entry, so we can't easily
// inject the wrapper here.
//
// The previous @sentry/nextjs config pulled @sentry/node + @opentelemetry
// into the bundle, both of which require Node-only modules (os, util,
// child_process, perf_hooks) that esbuild can't resolve for the Workers
// target. The build failed at OpenNext's bundling step with "Could not
// resolve 'util'" et al.
//
// Today the main worker's error visibility comes from:
//   • Workers tail (wrangler tail) — 100% sampled structured JSON via
//     lib/log.ts and Next's onRequestError console output
//   • Cloudflare's built-in Workers observability dashboard
//
// To re-enable Sentry on the main worker, wrap the OpenNext worker entry
// with `withSentry` from @sentry/cloudflare. The consumer worker already
// does this in src/workers/queue-consumer.ts.

export {};
