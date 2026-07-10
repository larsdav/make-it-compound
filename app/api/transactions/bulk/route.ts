/**
 * POST /api/transactions/bulk
 *
 * Mobile parity for `bulkUpdateTransactionCategory` and
 * `bulkDeleteTransactions` Server Actions in `app/(app)/actions.ts`.
 *
 * Body is a discriminated union:
 *
 *   { op: "categorize", ids: string[], categoryId: string | null }
 *     → UPDATE transactions SET category_id = ?, ai_confidence bumped to 'high'
 *       when assigning a real (non-null) category. Same ai_confidence rule
 *       as the Server Action — the user confirmed by selecting.
 *
 *   { op: "delete", ids: string[] }
 *     → DELETE FROM transactions WHERE id IN (...) AND user_id = ? AND is_manual = 1
 *       Plaid-synced rows are protected via the is_manual = 1 filter.
 *
 * Cap of 500 ids per request. D1's real per-statement bound-parameter limit
 * is ~100 — a naive `id IN (...)` built from the full list WOULD throw
 * above that. The shared helpers in lib/mutations/transactions.ts
 * (dbBulkCategorize / dbBulkDelete / dbBulkSetExcludedFromRate) chunk the
 * id list internally at ≤90 ids/statement and run the chunks in a single
 * batch() call, so a 500-id request is safe. 500 itself is chosen to keep
 * payload size + audit metadata reasonable, not because the bind limit
 * doesn't apply — dynamically generated placeholders still count as bound
 * params.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbBulkCategorize, dbBulkDelete, dbBulkSetExcludedFromRate } from "@/lib/mutations";

const log = logger.child({ module: "api.transactions.bulk" });

const MAX_IDS = 500;

const bodySchema = z.discriminatedUnion("op", [
  z.object({
    op:         z.literal("categorize"),
    ids:        z.array(z.string().uuid()).min(1).max(MAX_IDS),
    categoryId: z.union([z.string().uuid(), z.null()]),
  }),
  z.object({
    op:  z.literal("delete"),
    ids: z.array(z.string().uuid()).min(1).max(MAX_IDS),
  }),
  z.object({
    op:       z.literal("exclude"),
    ids:      z.array(z.string().uuid()).min(1).max(MAX_IDS),
    excluded: z.boolean(),
  }),
]);

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const data = parsed.data;

  const env    = await getEnvAsync();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Household edit scope: category + one-off are shared budget metadata, so
  // either member may set them on the other's rows (matches the web bulk
  // action + the single-row PATCH). Solo users collapse to `user_id = self`.
  // Delete stays owner-only (built into dbBulkDelete) and ignores this scope.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  try {
    if (data.op === "categorize") {
      // Same shared helper as the `bulkUpdateTransactionCategory` Server Action
      // — it stamps category_source='user' (so a later AI sync won't silently
      // overwrite an explicit user choice) and bumps ai_confidence to 'high'.
      await dbBulkCategorize(ledger, user.id, data.ids, data.categoryId, sc.whereClause, sc.binds);
      void auditAction({
        userId:       user.id,
        action:       "transaction.bulk_update",
        resourceType: "transaction",
        success:      true,
        metadata:     { count: data.ids.length, categoryId: data.categoryId },
      });
      await invalidateRecurringCaches(user.id, env);
      if (data.categoryId !== null) {
        const { track } = await import("@/lib/analytics/track");
        track(env, "transaction_categorized", {
          userId:   user.id,
          value:    data.ids.length,
          metadata: { surface: "api", bulk: "true" },
        });
      }
    } else if (data.op === "delete") {
      await dbBulkDelete(ledger, user.id, data.ids);
      void auditAction({
        userId:       user.id,
        action:       "transaction.delete",
        resourceType: "transaction",
        success:      true,
        metadata:     { count: data.ids.length, bulk: true },
      });
      // Deleting manual rows changes spend/income totals — bust the
      // transaction-derived caches like the categorize/exclude branches
      // (and the single-row DELETE + the web bulkDeleteTransactions action).
      await invalidateRecurringCaches(user.id, env);
    } else {
      // exclude — same shared helper as the bulkSetExcludedFromRate Server
      // Action (spend rows only). Changes the savings rate + budget judgment,
      // so bust the transaction-derived caches like every other write path.
      await dbBulkSetExcludedFromRate(ledger, user.id, data.ids, data.excluded, sc.whereClause, sc.binds);
      void auditAction({
        userId:       user.id,
        action:       "transaction.bulk_exclude_from_rate",
        resourceType: "transaction",
        success:      true,
        metadata:     { count: data.ids.length, excluded: data.excluded, surface: "api" },
      });
      await invalidateRecurringCaches(user.id, env);
    }
  } catch (err) {
    log.error("bulk_op_failed", { userId: user.id, op: data.op, err });
    return serverError();
  }

  await flushBookmark(ledger);
  return NextResponse.json({ ok: true });
}
