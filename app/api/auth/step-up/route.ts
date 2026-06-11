/**
 * POST /api/auth/step-up — bearer-client step-up minting.
 *
 * The mobile flow: the app runs a TOTP challenge+verify through supabase-js
 * (which rotates the session and stamps a fresh `totp` entry into the access
 * token's `amr` claims), then calls this route with the NEW token. We verify
 * the token (JWKS) and check the `totp` amr timestamp is within the step-up
 * window; if so we mint the same HMAC proof the web's `mic-mfa-step` cookie
 * carries — but user-bound and returned in the body, for replay as the
 * `x-mic-step-up` header on gated routes (account delete, data export,
 * session revoke, recovery codes).
 *
 * Stable error codes:
 *   mfa_not_enrolled — token is aal1 (no factor); client routes to enrollment
 *   mfa_required     — factor exists but no fresh totp amr; client runs a challenge
 *   unavailable      — STEP_UP_SECRET not configured (gates are no-ops anyway)
 */

import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { unauthorized, apiError } from "@/lib/api-error";
import { mintStepUpToken } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";

const FRESHNESS_MS = 5 * 60 * 1000; // same window the gates check

export async function POST() {
  const h = await headers();
  const auth = h.get("authorization");
  if (!auth?.startsWith("Bearer ")) return unauthorized();
  const token = auth.slice("Bearer ".length).trim();

  const { verifyAccessTokenString } = await import("@/lib/auth/jwt-fast");
  const fast = await verifyAccessTokenString(token);
  if (!fast) return unauthorized();

  if (fast.aal !== "aal2") {
    return apiError(403, "Set up two-factor authentication first.", {
      code: "mfa_not_enrolled",
    });
  }

  const totp = fast.amr
    .filter((m) => m.method === "totp")
    .sort((a, b) => b.timestamp - a.timestamp)[0];
  const freshEnough =
    totp !== undefined && Date.now() - totp.timestamp * 1000 <= FRESHNESS_MS;
  if (!freshEnough) {
    return apiError(403, "Confirm with your authenticator app to continue.", {
      code: "mfa_required",
    });
  }

  const minted = await mintStepUpToken(fast.id);
  if (!minted) {
    // No secret configured — the downstream gates are no-ops too, so tell
    // the client to proceed without a token.
    return apiError(503, "Step-up is not configured.", { code: "unavailable" });
  }

  void auditAction({
    userId:  fast.id,
    action:  "auth.stepup_verified",
    success: true,
    metadata: { transport: "bearer" },
  });

  return NextResponse.json({ token: minted, expiresInMs: FRESHNESS_MS });
}
