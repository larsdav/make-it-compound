/**
 * Infrastructure metrics sink — Cloudflare Analytics Engine.
 *
 * Separate from lib/analytics/track.ts (product/funnel events) — same
 * ANALYTICS binding, different semantic contract:
 *   track()       → user-action events (onboarding, goal created, …)
 *   writeMetric() → system health counters/gauges (sync outcomes, AI spend, …)
 *
 * Analytics Engine schema (fixed slots):
 *   indexes[0] = metric name          → WHERE index1 = 'plaid.sync.completed'
 *   blobs[0]   = environment          → "production" | "dev"
 *   blobs[1]   = label1 (optional)    → first tag dimension (e.g. trigger type)
 *   blobs[2]   = label2 (optional)    → second tag dimension (e.g. error code)
 *   doubles[0] = value                → primary numeric value (default 1)
 *   doubles[1] = value2 (optional)    → secondary numeric value
 *
 * Querying (Cloudflare Workers Analytics Engine SQL API):
 *   SELECT SUM(_sample_interval * double1) AS total
 *   FROM compound_events
 *   WHERE index1 = 'plaid.sync.completed'
 *     AND timestamp > NOW() - INTERVAL '7' DAY
 *
 * writeDataPoint is synchronous and non-blocking — never await this.
 * A missing binding is silently ignored so dev/test environments work
 * without the binding wired.
 */

import type { AnalyticsEngineDataset } from "@cloudflare/workers-types";

export interface MetricOptions {
  /** Primary numeric value. Defaults to 1 (counter increment). */
  value?: number;
  /** Optional second numeric value (e.g. duration alongside a count). */
  value2?: number;
  /** First string label / dimension (e.g. trigger type, event type). */
  label1?: string;
  /** Second string label / dimension (e.g. error code, status). */
  label2?: string;
}

type MetricEnv = { ANALYTICS?: AnalyticsEngineDataset; ENVIRONMENT?: string };

/**
 * Write a single metric data point. Fire-and-forget — never throws.
 *
 * @param env     Worker env (must have ANALYTICS binding)
 * @param metric  Dot-namespaced metric name, e.g. "plaid.sync.completed"
 * @param opts    Numeric values + string label dimensions
 */
export function writeMetric(
  env:    MetricEnv,
  metric: string,
  opts:   MetricOptions = {},
): void {
  if (!env.ANALYTICS) return;
  try {
    env.ANALYTICS.writeDataPoint({
      indexes: [metric],
      blobs:   [
        env.ENVIRONMENT ?? "production",
        opts.label1 ?? "",
        opts.label2 ?? "",
      ],
      doubles: [
        opts.value  ?? 1,
        opts.value2 ?? 0,
      ],
    });
  } catch {
    // Analytics Engine is best-effort — a write failure must never affect
    // the real operation.
  }
}
