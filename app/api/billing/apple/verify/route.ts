/**
 * POST /api/billing/apple/verify — instant entitlement after a StoreKit
 * purchase (or restore) on the iOS app.
 *
 * The app sends a transaction id from the just-completed purchase; the
 * server fetches AUTHORITATIVE state from the App Store Server API
 * (client-asserted payload contents are never trusted — the id is the only
 * input used) and writes the row through the same single-writer sync helper
 * the webhook uses, so webhook/verify races converge. The caller's identity
 * anchors correlation; a transaction whose appAccountToken belongs to a
 * different account is refused (`wrong_account`), never re-homed.
 *
 * Idempotent — the app retries this call for any pending/unfinished
 * transaction on launch, and calls it once per restored transaction.
 *
 * Stable codes (mobile contract — never rename): `apple_not_configured`,
 * `transaction_not_found`, `unknown_product`, `wrong_account`,
 * `family_shared`, `provider_conflict`, `apple_unavailable`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { getApiUser } from "@/lib/auth/api-user";
import { apiError, unauthorized, badRequest } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { writeAuditLog } from "@/lib/audit";
import { appleIapConfig, AppleApiError } from "@/lib/billing/apple/server-api";
import { syncAppleSubscription } from "@/lib/billing/apple/sync";

const log = logger.child({ module: "api.billing.apple.verify" });

// Apple transaction ids are numeric strings; keep the accept-set tight.
const bodySchema = z.object({
  transactionId: z.string().regex(/^\d{1,32}$/, "transactionId must be a numeric Apple transaction id"),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  if (!appleIapConfig()) {
    return apiError(503, "In-app purchases are not available right now.", { code: "apple_not_configured" });
  }

  let transactionId: string;
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return badRequest("Invalid request body", parsed.error.issues);
    transactionId = parsed.data.transactionId;
  } catch {
    return badRequest("Invalid JSON body");
  }

  try {
    const env = await getEnvAsync();
    const result = await syncAppleSubscription(env, transactionId, { authenticatedUserId: user.id });

    void writeAuditLog(req, {
      userId:       user.id,
      action:       "subscription.updated",
      resourceType: "subscription",
      resourceId:   transactionId,
      success:      result.outcome === "written",
      metadata:     { provider: "apple", via: "verify", outcome: result.outcome },
    });

    switch (result.outcome) {
      case "written":
        return NextResponse.json({
          subscription: {
            plan:            result.plan,
            status:          result.status,
            planTier:        result.tier,
            billingProvider: "apple" as const,
          },
        });
      case "not_found":
        return apiError(404, "That purchase couldn't be found. If you just bought it, try again in a moment.", {
          code: "transaction_not_found",
        });
      case "unknown_product":
        return apiError(422, "That purchase isn't a Compound subscription.", { code: "unknown_product" });
      case "wrong_account":
        return apiError(403, "This purchase belongs to a different Compound account. Sign in with the account that made it.", {
          code: "wrong_account",
        });
      case "family_shared":
        return apiError(403, "Family-shared purchases aren't supported.", { code: "family_shared" });
      case "provider_conflict":
        return apiError(409, "Your subscription is billed on the web, so this purchase wasn't applied. Contact support if you were charged.", {
          code: "provider_conflict",
        });
      case "unmatched":
        // Unreachable on this authenticated path; defensive.
        return apiError(422, "This purchase couldn't be linked to your account.", { code: "wrong_account" });
    }
  } catch (err) {
    if (err instanceof AppleApiError) {
      log.error("apple_verify_api_error", { status: err.status, apiErrorCode: err.apiErrorCode, err });
      // `apple_unavailable`, not `provider_unavailable` — that slug already
      // belongs to the home-value routes with home-value copy on mobile.
      return apiError(502, "The App Store couldn't be reached. Your purchase is safe — try again shortly.", {
        code: "apple_unavailable",
      });
    }
    log.error("apple_verify_failed", { err });
    return apiError(500, "Something went wrong applying your purchase. Your purchase is safe — try again shortly.", {
      code: "server_error",
    });
  }
}
