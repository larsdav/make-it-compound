/**
 * /api/transactions/transfer-pairs — mobile mirror of the transfer-pairing
 * review surface (web: SuggestedTransfersCard + the TransactionRow context
 * menu, Server Actions in app/(app)/app/transactions/transfer-actions.ts).
 *
 *   GET  — the caller's pending 'suggested' pairs (newest first, ≤25), the
 *          same lib/transfers/pairing.listSuggestedPairs read the web card
 *          renders. Shape: transferPairsResponseSchema.
 *   POST — manually mark a single transaction as a transfer (no matched
 *          opposite leg): body { txnId }. Creates a confirmed half-pair and
 *          stamps the txn with the "Account transfer" system category —
 *          identical semantics to the web `markTransactionAsTransfer` action.
 *
 * Transfer pairs are strictly USER-scoped (both legs of a pair belong to one
 * user — recordPair's invariant), matching the Server Actions; there is no
 * household read scope here, unlike the transactions list.
 *
 * Stable error codes: `transaction_not_found` (404 on POST).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { ensureSystemCategories } from "@/lib/categories/system";
import { listSuggestedPairs, markAsTransferManual } from "@/lib/transfers/pairing";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { TransferPairsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.transactions.transfer-pairs" });

/** Matches the listSuggestedPairs default — the review inbox is small by design. */
const LIST_LIMIT = 25;

export async function GET(): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const suggestions = await listSuggestedPairs(user.id, env, LIST_LIMIT);

    const payload = {
      pairs: suggestions.map(({ pair, outflow, inflow }) => ({
        id:          pair.id,
        amountCents: pair.amount_cents,
        detectedVia: pair.detected_via,
        confidence:  pair.confidence,
        createdAt:   pair.created_at,
        outflow: outflow
          ? {
              id:          outflow.id,
              date:        outflow.date,
              name:        outflow.name,
              accountId:   outflow.account_id,
              amountCents: outflow.amount_cents,
            }
          : null,
        inflow: inflow
          ? {
              id:          inflow.id,
              date:        inflow.date,
              name:        inflow.name,
              accountId:   inflow.account_id,
              amountCents: inflow.amount_cents,
            }
          : null,
      })),
    } satisfies TransferPairsResponse;

    return NextResponse.json(payload);
  } catch (err) {
    log.error("list_failed", { userId: user.id, err });
    return serverError();
  }
}

const markSchema = z.object({ txnId: z.string().uuid() });

export async function POST(req: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = markSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.issues);

  try {
    const env = await getEnvAsync();
    const { accountTransferId } = await ensureSystemCategories(user.id, env);
    const pairId = await markAsTransferManual(parsed.data.txnId, user.id, accountTransferId, env);
    if (!pairId) {
      return apiError(404, "Transaction not found", { code: "transaction_not_found" });
    }
    void auditAction({
      userId:       user.id,
      action:       "transfer.marked_manual",
      resourceType: "transfer_pair",
      resourceId:   pairId,
      metadata:     { txn_id: parsed.data.txnId },
      success:      true,
    });
    // The txn's category flipped to the transfer system category — every
    // transaction-derived aggregate cache must recompute (harmless if the
    // pairing helper also busts).
    await invalidateRecurringCaches(user.id, env);
    return NextResponse.json({ ok: true as const });
  } catch (err) {
    log.error("mark_failed", { userId: user.id, err });
    return serverError();
  }
}
