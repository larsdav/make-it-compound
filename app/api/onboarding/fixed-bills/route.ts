/**
 * /api/onboarding/fixed-bills — Plan Ahead setup, screen 2.
 *
 *   GET ?include_medium=true — recurring charges detected from the user's
 *     ledger as fixed-bill candidates. Detection rides the existing
 *     recurring pipeline (Plaid recurring streams + the 90-day heuristic in
 *     lib/recurring.ts) rather than a bespoke scan. `high` confidence =
 *     Plaid MATURE stream or seen in ≥2 of the last 3 months; `medium`
 *     (returned only with include_medium) = everything else the detector
 *     surfaced. Stale (likely-cancelled) charges are excluded.
 *
 *   POST { bills: [{ merchantName, amountCents, dueDay, sourceAccountId? }] }
 *     — clean-replaces the user's fixed_bills rows in one batch and upserts
 *     budget_setup (budget_method='plan_ahead', method_data.fixed_total_cents).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { getRecurringBillsForUser } from "@/lib/recurring";
import { dbReplaceFixedBills, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import type { DetectedFixedBillsResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.onboarding.fixed-bills" });

/** Heuristic floor for `high` confidence without a MATURE Plaid stream:
 *  observed in at least 2 of the last 3 months (monthlyFrequency is the
 *  fraction of the last 6 months the merchant appeared). */
const HIGH_CONFIDENCE_FREQUENCY = 2 / 3;

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const includeMedium = req.nextUrl.searchParams.get("include_medium") === "true";

  try {
    const env = await getEnvAsync();
    const detected = await getRecurringBillsForUser(user.id, env);

    const bills = detected
      .filter((b) => !b.stale)
      .map((b) => {
        const confidence: "high" | "medium" =
          b.plaidStatus === "MATURE" || b.monthlyFrequency >= HIGH_CONFIDENCE_FREQUENCY
            ? "high"
            : "medium";
        return {
          id:                 crypto.randomUUID(),
          merchantName:       b.merchant,
          amountCents:        b.expectedCents ?? b.typicalCents,
          inferredDueDay:     b.typicalDay >= 1 && b.typicalDay <= 31 ? b.typicalDay : null,
          sourceAccountLast4: null,
          confidence,
        };
      })
      .filter((b) => includeMedium || b.confidence === "high");

    const body: DetectedFixedBillsResponse = { bills };
    return jsonPrivate(body);
  } catch (err) {
    log.error("detect_failed", { userId: user.id, err });
    return serverError();
  }
}

const postBillSchema = z.object({
  merchantName:    z.string().trim().min(1).max(120),
  amountCents:     z.number().int().min(0).max(100_000_00),
  dueDay:          z.number().int().min(1).max(31).nullable(),
  sourceAccountId: z.string().uuid().optional(),
});
const postBodySchema = z.object({
  bills: z.array(postBillSchema).max(100),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  // Household partners follow the owner's budget and can't modify its setup
  // (Gap 2) — stable code `owner_only`.
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = postBodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const fixedTotalCents = await dbReplaceFixedBills(
      core,
      user.id,
      parsed.data.bills.map((b) => ({
        merchantName:    b.merchantName,
        amountCents:     b.amountCents,
        dueDay:          b.dueDay,
        sourceAccountId: b.sourceAccountId ?? null,
      })),
    );
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "plan_ahead",
      methodData:   { fixed_total_cents: fixedTotalCents },
    });

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.fixed_bills.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { count: parsed.data.bills.length, fixedTotalCents },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "plan_ahead", step: 1, step_name: "fixed_bills",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: parsed.data.bills.length, fixedTotalCents });
  } catch (err) {
    log.error("save_failed", { userId: user.id, count: parsed.data.bills.length, err });
    return serverError();
  }
}
