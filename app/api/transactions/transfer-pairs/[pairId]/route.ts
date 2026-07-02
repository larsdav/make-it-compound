/**
 * POST /api/transactions/transfer-pairs/[pairId] — resolve one transfer pair.
 *
 * Body: { action: "confirm" | "reject" | "unlink" }. Mobile mirror of the web
 * Server Actions (confirmTransferPair / rejectTransferPair /
 * unlinkTransferPair in app/(app)/app/transactions/transfer-actions.ts) —
 * both call the SAME lib/transfers/pairing.ts helpers:
 *
 *   confirm — 'suggested' → 'confirmed'; stamps BOTH legs with the user's
 *             "Account transfer" system category so aggregates exclude them.
 *   reject  — 'suggested' → 'rejected'; transactions untouched. Rejections
 *             stick: the heuristic pass won't re-suggest the same two legs.
 *   unlink  — deletes a 'confirmed' pair and resets both legs' category to
 *             NULL (false positive after the fact).
 *
 * User-scoped like the Server Actions (a pair's two legs always belong to
 * one user). Stable error code: `pair_not_found` (404) — covers both a
 * foreign/unknown id and a pair already resolved (the helpers can't
 * distinguish, and neither does the web action's "not found or already
 * handled" copy).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { ensureSystemCategories } from "@/lib/categories/system";
import { confirmPair, rejectPair, unlinkPair } from "@/lib/transfers/pairing";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.transactions.transfer-pairs.item" });

const idSchema   = z.string().uuid();
const bodySchema = z.object({ action: z.enum(["confirm", "reject", "unlink"]) });

const AUDIT_ACTION = {
  confirm: "transfer.pair_confirmed",
  reject:  "transfer.pair_rejected",
  unlink:  "transfer.pair_unlinked",
} as const;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ pairId: string }> },
): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { pairId } = await params;
  if (!idSchema.safeParse(pairId).success) return badRequest("Invalid pair id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.issues);
  const { action } = parsed.data;

  try {
    const env = await getEnvAsync();

    let pair: { outflow_txn_id: string | null; inflow_txn_id: string | null } | null = null;
    if (action === "confirm") {
      const { accountTransferId } = await ensureSystemCategories(user.id, env);
      pair = await confirmPair(pairId, user.id, accountTransferId, env);
    } else if (action === "reject") {
      pair = await rejectPair(pairId, user.id, env);
    } else {
      pair = await unlinkPair(pairId, user.id, env);
    }

    if (!pair) {
      return apiError(404, "Pair not found or already handled", { code: "pair_not_found" });
    }

    void auditAction({
      userId:       user.id,
      action:       AUDIT_ACTION[action],
      resourceType: "transfer_pair",
      resourceId:   pairId,
      metadata:     { outflow_txn_id: pair.outflow_txn_id, inflow_txn_id: pair.inflow_txn_id },
      success:      true,
    });

    // confirm/unlink recategorize the legs; reject only flips pair status but
    // busting is cheap and keeps the mutating ops uniform (harmless if the
    // pairing helper also busts).
    await invalidateRecurringCaches(user.id, env);

    return NextResponse.json({ ok: true as const });
  } catch (err) {
    log.error("resolve_failed", { userId: user.id, pairId, action, err });
    return serverError();
  }
}
