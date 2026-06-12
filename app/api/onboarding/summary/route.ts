/**
 * /api/onboarding/summary — Plan Ahead setup, screen 5.
 *
 *   GET — the three-bucket rollup: fixed total, day-to-day target, sinking
 *     total, remainder + percentages. Income falls back to
 *     profiles.monthly_income_cents when budget_setup hasn't recorded one;
 *     when neither exists, percentage fields are null and the UI prompts
 *     for income inline.
 *
 *   POST { monthlyIncomeCents } — saves the inline income answer to
 *     budget_setup.monthly_income_cents.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import type { OnboardingSummaryResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";

const log = logger.child({ module: "api.onboarding.summary" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const [setup, profileTakeHome, coach] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, user.id),
      resolveProfileTakeHomeCents(env.DB_CORE, user.id),
      env.DB_CORE
        .prepare("SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
        .bind(user.id)
        .first<{ id: string }>(),
    ]);

    const md = setup?.methodData ?? { daytoday_budget_cents: 0, fixed_total_cents: 0, sinking_total_cents: 0 };
    const income = setup?.monthlyIncomeCents ?? profileTakeHome;
    const allocated = md.fixed_total_cents + md.daytoday_budget_cents + md.sinking_total_cents;
    const remainder = income !== null ? income - allocated : null;
    const pct = (cents: number) =>
      income !== null && income > 0 ? Math.round((cents / income) * 100) : null;

    const body: OnboardingSummaryResponse = {
      monthlyIncomeCents:  income,
      incomeSyncedFromProfile: setup ? setup.incomeSource === "profile" : profileTakeHome !== null,
      fixedTotalCents:     md.fixed_total_cents,
      daytodayBudgetCents: md.daytoday_budget_cents,
      sinkingTotalCents:   md.sinking_total_cents,
      remainderCents:      remainder,
      fixedPct:            pct(md.fixed_total_cents),
      daytodayPct:         pct(md.daytoday_budget_cents),
      sinkingPct:          pct(md.sinking_total_cents),
      remainderPct:        remainder !== null ? pct(remainder) : null,
      coachConnected:      !!coach,
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("summary_failed", { userId: user.id, err });
    return serverError();
  }
}

const bodySchema = z.object({
  monthlyIncomeCents: z.number().int().min(0).max(10_000_000_00),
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
      budgetMethod:       "plan_ahead",
      monthlyIncomeCents: parsed.data.monthlyIncomeCents,
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.income.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { monthlyIncomeCents: parsed.data.monthlyIncomeCents },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("income_save_failed", { userId: user.id, err });
    return serverError();
  }
}
