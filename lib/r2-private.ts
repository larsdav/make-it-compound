/**
 * Private-vs-public R2 segregation helpers.
 *
 * `compound-files` (binding `R2`) is served publicly at
 * assets.makeitcompound.com — an R2 custom domain serves the ENTIRE bucket,
 * so only genuinely public assets (avatars/, coach-avatars/, brand-logos/)
 * may live there. Everything else — monthly reports, GDPR exports, cold
 * transaction/webhook/email/coach-access/session-note archives — belongs in
 * the private `compound-private` bucket (binding `R2_PRIVATE`, no public
 * domain).
 *
 * Writes: use `requirePrivateR2()` — it throws rather than ever letting a
 * sensitive object land in the public bucket (fail loud, mirroring
 * getBillingProvider()).
 *
 * Reads: objects written before the 2026-07-01 segregation still live in the
 * legacy public bucket until the one-time migration completes, so reads probe
 * private first and fall back to legacy. Once the migration has run, the
 * fallback simply never hits.
 */

import type { R2Bucket, R2Object, R2ObjectBody } from "@cloudflare/workers-types";

export interface R2SplitEnv {
  R2: R2Bucket;
  R2_PRIVATE?: R2Bucket;
}

/** The bucket sensitive objects are written to. Throws when unbound — a
 *  misconfigured worker must fail its write, never quietly publish. */
export function requirePrivateR2(env: R2SplitEnv): R2Bucket {
  if (!env.R2_PRIVATE) {
    throw new Error(
      "R2_PRIVATE binding is missing — refusing to write a sensitive object to the public compound-files bucket. Bind compound-private in wrangler[.consumer].jsonc.",
    );
  }
  return env.R2_PRIVATE;
}

/** Get with legacy fallback: private bucket first, then the pre-migration
 *  location in the public bucket. */
export async function r2GetPrivate(env: R2SplitEnv, key: string): Promise<R2ObjectBody | null> {
  if (env.R2_PRIVATE) {
    const hit = await env.R2_PRIVATE.get(key);
    if (hit) return hit;
  }
  return env.R2.get(key);
}

/** Head with the same private-first / legacy-fallback semantics as r2GetPrivate. */
export async function r2HeadPrivate(env: R2SplitEnv, key: string): Promise<R2Object | null> {
  if (env.R2_PRIVATE) {
    const hit = await env.R2_PRIVATE.head(key);
    if (hit) return hit;
  }
  return env.R2.head(key);
}

/** List a prefix across both buckets, merged by key (private wins). Only the
 *  fields common to a listing (`objects`) are returned; pagination is capped
 *  at one page per bucket, matching the existing single-page callers. */
export async function r2ListPrivate(
  env: R2SplitEnv,
  options: { prefix: string; limit?: number },
): Promise<R2Object[]> {
  const [priv, legacy] = await Promise.all([
    env.R2_PRIVATE ? env.R2_PRIVATE.list(options) : Promise.resolve(null),
    env.R2.list(options),
  ]);
  const byKey = new Map<string, R2Object>();
  for (const o of legacy.objects ?? []) byKey.set(o.key, o);
  for (const o of priv?.objects ?? []) byKey.set(o.key, o);
  return [...byKey.values()];
}

/** Delete a key from both buckets (used by lifecycle deletion sweeps so
 *  pre-migration legacy objects are erased too). Best-effort per bucket. */
export async function r2DeletePrivateAndLegacy(env: R2SplitEnv, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  if (env.R2_PRIVATE) await env.R2_PRIVATE.delete(keys);
  await env.R2.delete(keys);
}
