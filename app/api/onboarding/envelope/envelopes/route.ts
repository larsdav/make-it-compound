/**
 * GET/POST /api/onboarding/envelope/envelopes — envelope setup, screen 3.
 *
 * GET returns what's already saved (resume support) plus the stored income.
 * POST clean-replaces the user's envelope_buckets (pre-completion only —
 * the clean replace also drops ledger rows + mappings, which is the intended
 * onboarding-restart outcome).
 *
 * Unlike zero-based, envelopes do NOT need to sum to income — envelopes are
 * spending limits, not a full allocation; income left unfunded is simply not
 * envelope-tracked. Over-allocating beyond income is allowed too (a carry
 * surplus may legitimately fund it) — the UI shows an advisory readout, the
 * server only validates per-envelope shape.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { dbListEnvelopes, dbReplaceEnvelopes } from "@/lib/budget-methods/envelope/setup";
import { analyticsEnvelopeName, isCustomEnvelopeName } from "@/lib/budget-methods/defaults";
import { CUSTOM_COLOR_RAMPS } from "@/lib/budget-methods/types";
import type { EnvelopeSetupStateResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";

const log = logger.child({ module: "api.onboarding.envelope.envelopes" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const [setup, envelopes] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, user.id),
      dbListEnvelopes(env.DB_CORE, user.id),
    ]);
    // No setup row yet (fresh entry into the flow): prefill the income step
    // from the household-summed profile take-home when set; either way tell
    // the flow when income is profile-synced so the input renders read-only.
    const profileTakeHome = setup ? null : await resolveProfileTakeHomeCents(env.DB_CORE, user.id);
    const body: EnvelopeSetupStateResponse = {
      monthlyIncomeCents:      setup?.monthlyIncomeCents ?? profileTakeHome,
      incomeSyncedFromProfile: setup ? setup.incomeSource === "profile" : profileTakeHome !== null,
      envelopes: envelopes.map((e) => ({
        name:                e.name,
        color:               e.color,
        monthlyFundingCents: e.monthlyFundingCents,
        sortOrder:           e.sortOrder,
      })),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const envelopeSchema = z.object({
  name:                z.string().trim().min(1).max(60),
  color:               z.enum(CUSTOM_COLOR_RAMPS).nullable(),
  monthlyFundingCents: z.number().int().min(0).max(1_000_000_00),
  sortOrder:           z.number().int().min(0).max(10_000),
});

const bodySchema = z.object({
  envelopes: z.array(envelopeSchema).min(1).max(50),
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
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.monthlyIncomeCents === null) {
      return apiError(409, "Add your monthly income first", { code: "income_missing" });
    }

    // The clean replace drops ledger history + mappings — onboarding only.
    // A COMPLETED setup must edit envelopes through the (future) settings
    // editor's soft-delete path instead, never a re-run of this screen.
    if (setup.completedAt) {
      return apiError(409, "Setup is already complete", { code: "already_complete" });
    }

    // Snapshot existing names BEFORE the clean-replace so the
    // `envelope.envelope_added` events below only fire for new envelopes.
    const existingNames = new Set((await dbListEnvelopes(core, user.id)).map((e) => e.name));

    const fundedTotal = await dbReplaceEnvelopes(
      core,
      user.id,
      parsed.data.envelopes.map((e) => ({
        name:                e.name,
        color:               e.color,
        monthlyFundingCents: e.monthlyFundingCents,
        sortOrder:           e.sortOrder,
      })),
    );
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "envelope",
      methodData: {
        envelope_count:        parsed.data.envelopes.length,
        funded_total_cents:    fundedTotal,
        unfunded_income_cents: setup.monthlyIncomeCents - fundedTotal,
      },
    });

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.envelopes.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { count: parsed.data.envelopes.length, fundedTotalCents: fundedTotal },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "envelope", step: 2, step_name: "envelopes",
    });
    for (const e of parsed.data.envelopes) {
      if (existingNames.has(e.name)) continue;
      trackEvent(env, "envelope.envelope_added", {
        user_id:       user.id,
        // Preset names pass through; user-typed names become "custom".
        envelope_name: analyticsEnvelopeName(e.name),
        is_custom:     isCustomEnvelopeName(e.name),
      });
    }
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
