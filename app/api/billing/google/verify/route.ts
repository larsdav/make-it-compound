/**
 * POST /api/billing/google/verify — instant entitlement after a Play Billing
 * purchase (or restore) on the Android app.
 *
 * The app sends the purchase token from the just-completed purchase; the
 * server fetches AUTHORITATIVE state from the Play Developer API
 * (client-asserted payload contents are never trusted — the token is the
 * only input used) and writes the row through the same single-writer sync
 * helper the RTDN webhook uses, so webhook/verify races converge. The
 * caller's identity anchors correlation; a purchase whose obfuscated account
 * id belongs to a different account is refused (`wrong_account`), never
 * re-homed. The sync also ACKNOWLEDGES the purchase (Google's 3-day
 * auto-refund guard) — an ack failure here is safe because the
 * SUBSCRIPTION_PURCHASED RTDN that always follows re-runs the same
 * idempotent path.
 *
 * Idempotent — the app retries this call for any pending/unfinished
 * purchase on launch, and calls it once per restored purchase.
 *
 * Stable codes (mobile contract — never rename): `google_not_configured`,
 * `transaction_not_found`, `purchase_pending`, `unknown_product`,
 * `wrong_account`, `provider_conflict`, `google_unavailable`.
 * (`transaction_not_found`, `unknown_product`, `wrong_account`,
 * `provider_conflict` are shared with the Apple verify route on purpose —
 * same mobile copy.)
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { getApiUser } from "@/lib/auth/api-user";
import { apiError, unauthorized, badRequest } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { writeAuditLog } from "@/lib/audit";
import { googlePlayConfig, GoogleApiError } from "@/lib/billing/google/play-api";
import { syncGoogleSubscription } from "@/lib/billing/google/sync";

const log = logger.child({ module: "api.billing.google.verify" });

// Play purchase tokens are long opaque strings; keep the accept-set tight
// but allow the full observed alphabet (alnum plus . _ - / + =).
const bodySchema = z.object({
  purchaseToken: z
    .string()
    .regex(/^[A-Za-z0-9._/+=-]{16,1024}$/, "purchaseToken must be a Google Play purchase token"),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  if (!googlePlayConfig()) {
    return apiError(503, "In-app purchases are not available right now.", { code: "google_not_configured" });
  }

  let purchaseToken: string;
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return badRequest("Invalid request body", parsed.error.issues);
    purchaseToken = parsed.data.purchaseToken;
  } catch {
    return badRequest("Invalid JSON body");
  }

  try {
    const env = await getEnvAsync();
    const result = await syncGoogleSubscription(env, purchaseToken, { authenticatedUserId: user.id });

    void writeAuditLog(req, {
      userId:       user.id,
      action:       "subscription.updated",
      resourceType: "subscription",
      resourceId:   purchaseToken.slice(0, 64),
      success:      result.outcome === "written",
      metadata:     { provider: "google", via: "verify", outcome: result.outcome },
    });

    switch (result.outcome) {
      case "written":
        return NextResponse.json({
          subscription: {
            plan:            result.plan,
            status:          result.status,
            planTier:        result.tier,
            billingProvider: "google" as const,
          },
        });
      case "not_found":
        return apiError(404, "That purchase couldn't be found. If you just bought it, try again in a moment.", {
          code: "transaction_not_found",
        });
      case "pending":
        return apiError(409, "Your payment is still processing. You'll get access automatically as soon as Google Play confirms it.", {
          code: "purchase_pending",
        });
      case "unknown_product":
        return apiError(422, "That purchase isn't a Compound subscription.", { code: "unknown_product" });
      case "wrong_account":
        return apiError(403, "This purchase belongs to a different Compound account. Sign in with the account that made it.", {
          code: "wrong_account",
        });
      case "provider_conflict":
        return apiError(409, "Your subscription is billed elsewhere, so this purchase wasn't applied. Contact support if you were charged.", {
          code: "provider_conflict",
        });
      case "unmatched":
        // Unreachable on this authenticated path; defensive.
        return apiError(422, "This purchase couldn't be linked to your account.", { code: "wrong_account" });
    }
  } catch (err) {
    if (err instanceof GoogleApiError) {
      log.error("google_verify_api_error", { status: err.status, err });
      return apiError(502, "Google Play couldn't be reached. Your purchase is safe — try again shortly.", {
        code: "google_unavailable",
      });
    }
    log.error("google_verify_failed", { err });
    return apiError(500, "Something went wrong applying your purchase. Your purchase is safe — try again shortly.", {
      code: "server_error",
    });
  }
}
