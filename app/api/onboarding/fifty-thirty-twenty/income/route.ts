/**
 * POST /api/onboarding/fifty-thirty-twenty/income — 50/30/20 setup, screen 2.
 *
 * Body: { monthlyIncomeCents } — monthly take-home income the three bucket
 * percentages are applied to. Upserts budget_setup with
 * budget_method='fifty_thirty_twenty'. Dollar targets are always derived at
 * read time, so re-saving income here updates them everywhere instantly.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";

const log = logger.child({ module: "api.onboarding.fifty-thirty-twenty.income" });

const bodySchema = z.object({
  monthlyIncomeCents: z.number().int().min(1).max(1_000_000_00),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod:       "fifty_thirty_twenty",
      monthlyIncomeCents: parsed.data.monthlyIncomeCents,
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.income.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { method: "fifty_thirty_twenty", monthlyIncomeCents: parsed.data.monthlyIncomeCents },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
