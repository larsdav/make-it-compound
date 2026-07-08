/**
 * "Does this user have a verified TOTP factor?" — KV-cached.
 *
 * The /api/* MFA gate (lib/auth/api-user.ts) needs this ONLY on the bearer
 * path at aal1. A bearer access token carries the current assurance level
 * (`aal`) but NOT enrollment, so to tell an enrolled-but-unchallenged session
 * (which the gate blocks) apart from a legitimately factorless account (which
 * it allows) we must look factors up out of band. The cookie path gets
 * `user.factors` for free from the getUser() it already does, so it never
 * calls in here.
 *
 * Source of truth is the Supabase admin `listFactors` API (one network call).
 * We cache the boolean in KV to keep the rare aal1 bearer path cheap and to
 * avoid hammering the admin API; the flag is busted on every
 * enroll/unenroll/recovery-redemption write path, and the short TTL bounds
 * staleness either way (mirrors the profile-cache pattern in
 * lib/subscription.ts).
 *
 * FAIL-OPEN: any lookup error resolves to `false` ("not enrolled" → do not
 * block). The gate must never deny a request because an availability blip left
 * enrollment unknown — identity is already verified by getApiUser.
 */
import type { KVNamespace } from "@cloudflare/workers-types";
import { createAdminClient } from "@/lib/auth/admin";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.mfa-enrollment-cache" });

const PREFIX = "mfa_enrolled:";
// 5-min safety net; busted explicitly on every factor write (enroll/unenroll/
// recovery redemption), so this only bounds staleness from OUT-OF-BAND changes
// (e.g. an operator editing factors directly via the Supabase dashboard).
const TTL_SECONDS = 300;

function cacheKey(userId: string): string {
  return `${PREFIX}${userId}`;
}

/**
 * True when `userId` has at least one VERIFIED TOTP factor. KV-cached with a
 * lazy admin-API backfill on miss; fail-open `false` on any error.
 */
export async function isMfaEnrolled(kv: KVNamespace, userId: string): Promise<boolean> {
  try {
    const cached = await kv.get(cacheKey(userId));
    if (cached === "1") return true;
    if (cached === "0") return false;
  } catch {
    // KV read failed — fall through to the authoritative admin lookup.
  }

  let enrolled = false;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
    if (error) {
      log.warn("list_factors_failed", { userId, err: error });
      return false; // unknown → fail-open (do not block)
    }
    enrolled = (data?.factors ?? []).some(
      (f) => f.factor_type === "totp" && f.status === "verified",
    );
  } catch (err) {
    log.warn("enrollment_lookup_failed", { userId, err });
    return false; // fail-open
  }

  try {
    await kv.put(cacheKey(userId), enrolled ? "1" : "0", { expirationTtl: TTL_SECONDS });
  } catch {
    // Non-fatal — the next aal1 request just re-derives.
  }
  return enrolled;
}

/**
 * Drop the cached enrollment flag. Call from EVERY path that changes a user's
 * verified-factor set: TOTP enroll (issueRecoveryCodesAction, after verify),
 * unenroll (REST + Server Action), and recovery-code redemption (deletes all
 * factors). Delete rather than write-through so the next lookup re-derives the
 * truth from the admin API — a partially-failed write can't leave a wrong
 * cached value. Best-effort; a failure just means the TTL clears it instead.
 */
export async function invalidateMfaEnrollment(kv: KVNamespace, userId: string): Promise<void> {
  try {
    await kv.delete(cacheKey(userId));
  } catch {
    // Non-fatal.
  }
}
