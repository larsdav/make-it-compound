/**
 * POST /api/coach/clients/[clientId]/pyf-flag-review — mark a client's
 * flagged transaction reviewed (clears it from the open-agenda list; the row
 * is kept, never deleted).
 *
 * This does NOT violate the "coach zone is read-only on client data" rule:
 * the flag's review state is coach-workflow metadata (like a session note's
 * lifecycle), not client financial data — the transaction itself is
 * untouched. Gate: real active coach connection only (admin bypass refused).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { dbMarkFlagReviewed } from "@/lib/budget-methods/pay-yourself-first/setup";

const log = logger.child({ module: "api.coach.pyf-flag-review" });

const bodySchema = z.object({
  transactionId: z.string().uuid(),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    const env = await getEnvAsync();
    const core = openWriteSession(env.DB_CORE);
    const reviewed = await dbMarkFlagReviewed(core, clientId, parsed.data.transactionId, user.id);
    if (!reviewed) return notFound("No open flag on that transaction");

    void auditAction({
      userId:       user.id,
      action:       "pyf.flag_reviewed",
      resourceType: "transaction",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { clientId },
    });
    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "pyf_flag.review",
      metadata:   { route: "api/coach/clients/[clientId]/pyf-flag-review" },
    });

    await flushBookmark(core);
    return NextResponse.json({ reviewed: true });
  } catch (err) {
    log.error("review_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}
