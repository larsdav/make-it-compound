/**
 * Shared-secret authentication for cron-triggered routes.
 *
 * Cloudflare Workers / cron-job.org / GitHub Actions etc. call these
 * endpoints with `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`. We compare
 * with a constant-time check so a leaked timing channel can't be used to
 * guess the secret byte-by-byte.
 *
 * The secret is configured via the JOBS_TRIGGER_SECRET env var. If unset,
 * we refuse every request — there is no anonymous fallback by design.
 */

import { timingSafeEqual } from "node:crypto";

export function verifyJobsTrigger(authHeader: string | null): { authorized: boolean; reason?: string } {
  const expected = process.env.JOBS_TRIGGER_SECRET;
  if (!expected) return { authorized: false, reason: "secret_not_configured" };

  if (!authHeader) return { authorized: false, reason: "missing_authorization_header" };

  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) return { authorized: false, reason: "bad_scheme" };

  const provided = authHeader.slice(prefix.length);
  // Buffers must be the same length for timingSafeEqual — pad to the larger.
  // Direct length check first is fine: it leaks length but not content.
  if (provided.length !== expected.length) return { authorized: false, reason: "bad_secret" };

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (!timingSafeEqual(a, b)) return { authorized: false, reason: "bad_secret" };

  return { authorized: true };
}
