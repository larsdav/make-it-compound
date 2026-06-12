/**
 * POST /api/pay-yourself-first/flag — flag/unflag a transaction for coach
 * review (the ONE per-transaction action PYF has; there is deliberately no
 * categorization). Body: { transactionId, flagged }.
 *
 * Flags persist in pyf_flagged_transactions (compound-core); the transaction
 * itself must belong to the viewer's budget scope. Household partner view
 * (Gap 2): PYF is read-plus-flag for partners — flags persist under the
 * OWNER's user_id, same as 50/30/20 mapping writes.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { dbSetTransactionFlag } from "@/lib/budget-methods/pay-yourself-first/setup";

const log = logger.child({ module: "api.pay-yourself-first.flag" });

const bodySchema = z.object({
  transactionId: z.string().uuid(),
  flagged:       z.boolean(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { transactionId, flagged } = parsed.data;

  try {
    const env = await getEnvAsync();
    const budgetOwnerId = await getBudgetOwnerId(env, user.id);
    const setup = await dbGetBudgetSetup(env.DB_CORE, budgetOwnerId);
    if (!setup || setup.budgetMethod !== "pay_yourself_first") {
      return notFound("No Pay Yourself First setup");
    }

    // Ownership check before the write — the transaction must exist in the
    // budget owner's ledger.
    const txn = await ledgerForUser(budgetOwnerId, env)
      .prepare("SELECT id, amount_cents FROM transactions WHERE user_id = ? AND id = ? LIMIT 1")
      .bind(budgetOwnerId, transactionId)
      .first<{ id: string; amount_cents: number }>();
    if (!txn) return notFound("Transaction not found");

    const core = openWriteSession(env.DB_CORE);
    await dbSetTransactionFlag(core, budgetOwnerId, transactionId, flagged);

    void auditAction({
      userId:       user.id,
      action:       flagged ? "pyf.transaction_flagged" : "pyf.transaction_unflagged",
      resourceType: "transaction",
      resourceId:   transactionId,
      success:      true,
      metadata:     { budgetOwnerId },
    });
    if (flagged) {
      trackEvent(env, "pyf.transaction_flagged", {
        user_id:      budgetOwnerId,
        amount_cents: Math.max(0, txn.amount_cents),
      });
    }

    await flushBookmark(core);
    return NextResponse.json({ saved: true, flagged });
  } catch (err) {
    log.error("flag_failed", { userId: user.id, err });
    return serverError();
  }
}
