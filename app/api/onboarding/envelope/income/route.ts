/**
 * POST /api/onboarding/envelope/income — envelope setup, screen 2.
 *
 * Body: { monthlyIncomeCents } — monthly take-home income, the funding pool
 * screen 3 draws from. Upserts budget_setup with budget_method='envelope'.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.onboarding.envelope.income" });

const bodySchema = z.object({
  monthlyIncomeCents: z.number().int().min(1).max(1_000_000_00),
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
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod:       "envelope",
      monthlyIncomeCents: parsed.data.monthlyIncomeCents,
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.income.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { method: "envelope", monthlyIncomeCents: parsed.data.monthlyIncomeCents },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "envelope", step: 1, step_name: "income",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
