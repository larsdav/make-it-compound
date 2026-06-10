/**
 * GET /api/coach/clients/[clientId]/budget?month=YYYY-MM-01
 *
 * Read-only coach view of one client's budget — identical shape + envelope
 * math to the client's own GET /api/budget (both call
 * lib/budget/envelopes.ts), scoped through the CLIENT's household so the
 * coach sees exactly the rows the client sees. There is deliberately no
 * write counterpart: coaches can never mutate client data.
 *
 * Gate: real active coach connection only (admin bypass refused, matching
 * the other mobile coach mirrors). Access is logged to coach_access_log.
 */

import { type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { getBudgetEnvelopes } from "@/lib/budget/envelopes";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.client-budget" });

const monthSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function currentMonthIso(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  const monthRaw = req.nextUrl.searchParams.get("month") ?? currentMonthIso();
  if (!monthSchema.safeParse(monthRaw).success) {
    return badRequest("Invalid month — expected YYYY-MM-01");
  }

  try {
    const body = await getBudgetEnvelopes(clientId, monthRaw);
    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "budget.view",
      metadata:   { month: monthRaw, route: "api/coach/clients/[clientId]/budget" },
    });
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, clientId, month: monthRaw, err });
    return serverError();
  }
}
