/**
 * /api/transaction-links
 *
 *   POST — link a recurring transaction (by merchant) to a manual debt/goal.
 *          On each future posted occurrence, sync auto-applies it
 *          (lib/transaction-links.applyTransactionLinks).
 *
 * Money stored as cents. The merchant string is normalized server-side
 * (normalizeMerchant) so jittered descriptions collapse to one key — same
 * key the matcher uses at sync time.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.transaction-links" });

const createSchema = z
  .object({
    targetKind:       z.enum(["debt", "goal"]),
    targetId:         z.string().uuid(),
    merchant:         z.string().min(1).max(200),
    applyMode:        z.enum(["full", "fixed", "principal"]).default("full"),
    fixedAmountCents: z.number().int().min(1).max(10_000_000_00).nullable().optional(),
  })
  .refine((d) => d.applyMode !== "fixed" || (d.fixedAmountCents ?? 0) > 0, {
    message: "fixedAmountCents is required when applyMode is 'fixed'",
    path:    ["fixedAmountCents"],
  })
  .refine((d) => !(d.applyMode === "principal" && d.targetKind === "goal"), {
    message: "principal mode applies to debts only",
    path:    ["applyMode"],
  });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const d = parsed.data;

  const pattern = normalizeMerchant(d.merchant);
  if (!pattern) return badRequest("Merchant could not be normalized");

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  // Verify the target exists in the caller's household scope AND is MANUAL
  // (no linked account). Account-linked targets derive their balance from the
  // account, so auto-applying a ledger row would double-count.
  const table = d.targetKind === "debt" ? "debts" : "goals";
  const target = await env.DB_CORE
    .prepare(`SELECT account_id FROM ${table} WHERE id = ? AND ${scope.sql} LIMIT 1`)
    .bind(d.targetId, ...scope.binds)
    .first<{ account_id: string | null }>();
  if (!target) return notFound();
  if (target.account_id) {
    return badRequest("This target is linked to an account and updates automatically — no transaction link needed.");
  }

  const id = crypto.randomUUID();
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO transaction_links
           (id, user_id, household_id, pattern_normalized, target_kind, target_id, apply_mode, fixed_amount_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        id, user.id, householdId, pattern,
        d.targetKind, d.targetId, d.applyMode,
        d.applyMode === "fixed" ? d.fixedAmountCents! : null,
      )
      .run();
  } catch (err) {
    log.error("create_failed", { userId: user.id, err });
    return serverError();
  }

  void auditAction({
    userId: user.id, action: "transaction_link.created", resourceType: "transaction_link",
    resourceId: id, success: true,
    metadata: { targetKind: d.targetKind, targetId: d.targetId, pattern, applyMode: d.applyMode },
  });
  return NextResponse.json({ id, pattern }, { status: 201 });
}
