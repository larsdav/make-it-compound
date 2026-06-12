/**
 * POST /api/settings/budget/envelope/envelopes — add one envelope to a LIVE
 * envelope setup (Gap-13-style post-setup edit; the onboarding clean-replace
 * is rejected once setup is complete, so this is the only add path).
 *
 * The new envelope joins the carry chain at carry_in = 0 on the next lazy
 * roll; its funding counts from the CURRENT month forward (no ledger row is
 * written here — ensureEnvelopeMonth materializes it on next summary read).
 * The method_data rollup (envelope_count / funded_total_cents /
 * unfunded_income_cents) is recomputed on every save.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { dbInsertEnvelope, dbListEnvelopes, refreshEnvelopeRollup } from "@/lib/budget-methods/envelope/setup";
import { CUSTOM_COLOR_RAMPS } from "@/lib/budget-methods/types";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.settings.budget.envelope" });

/** Mirrors the onboarding envelopes route's per-envelope shape. */
const bodySchema = z.object({
  name:                z.string().trim().min(1).max(60),
  color:               z.enum(CUSTOM_COLOR_RAMPS).nullable().default(null),
  monthlyFundingCents: z.number().int().min(0).max(1_000_000_00),
});

const MAX_ENVELOPES = 50;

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
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== "envelope") {
      return apiError(409, "No envelope budget to edit", { code: "method_mismatch" });
    }
    const existing = await dbListEnvelopes(core, user.id);
    if (existing.length >= MAX_ENVELOPES) {
      return apiError(400, "You've reached the maximum number of envelopes", { code: "too_many_envelopes" });
    }

    const id = await dbInsertEnvelope(core, user.id, {
      name:                parsed.data.name,
      color:               parsed.data.color,
      monthlyFundingCents: parsed.data.monthlyFundingCents,
    });
    await refreshEnvelopeRollup(core, user.id, setup.monthlyIncomeCents);

    void auditAction({
      userId:       user.id,
      action:       "budget_settings.envelope_added",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { envelopeId: id, monthlyFundingCents: parsed.data.monthlyFundingCents },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true, id });
  } catch (err) {
    log.error("add_failed", { userId: user.id, err });
    return serverError();
  }
}
