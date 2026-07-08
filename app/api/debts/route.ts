/**
 * /api/debts
 *
 *   GET  — list the authenticated user's debts
 *   POST — create a new debt
 *
 * Money stored as cents and APR as basis points (1bps = 0.01%) — same
 * shape the web Server Actions use. Client converts decimals to ints
 * before POST.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { dbCreateDebt } from "@/lib/mutations";
import { normalizeDebtTreatment } from "@/lib/mutations/debts";
import { resolveDebtBalanceCents } from "@/lib/debts";
import { logger } from "@/lib/log";
import type { DebtResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.debts" });

interface DebtRow {
  id:                     string;
  name:                   string;
  type:                   string;
  balance_cents:          number;
  original_balance_cents: number;
  apr_basis_points:       number;
  min_payment_cents:      number;
  payoff_strategy:        string;
  treatment:              string | null;
  account_id:             string | null;
  account_balance_cents:  number | null;
  created_at:             string;
}

function serialize(d: DebtRow): DebtResponse {
  // For account-linked debts the live account balance IS the amount owed;
  // balance_cents is only the fallback for manually-tracked debts.
  const balanceCents = resolveDebtBalanceCents({
    accountId:           d.account_id,
    accountBalanceCents: d.account_balance_cents,
    balanceCents:        d.balance_cents,
  });
  return {
    id:                   d.id,
    name:                 d.name,
    type:                 d.type,
    balanceCents,
    originalBalanceCents: d.original_balance_cents,
    aprBasisPoints:       d.apr_basis_points,
    minPaymentCents:      d.min_payment_cents,
    payoffStrategy:       d.payoff_strategy as DebtResponse["payoffStrategy"],
    treatment:            d.treatment as DebtResponse["treatment"] ?? null,
    accountId:            d.account_id,
    createdAt:            d.created_at,
  };
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    // Household-scoped: debts are a shared resource (migration 0010), so the
    // list shows BOTH spouses' debts — matching the web goals page and
    // GET /api/debts/[id]. A user-scoped query here showed mobile only the
    // logged-in member's debts while web showed the combined household.
    const { householdId } = await getHouseholdKey(user.id, env);
    const debtScope = sharedResourceWhere(householdId, user.id);
    const res = await env.DB_CORE
      .prepare(
        `SELECT d.id, d.name, d.type, d.balance_cents, d.original_balance_cents,
                d.apr_basis_points, d.min_payment_cents, d.payoff_strategy,
                d.treatment, d.account_id, d.created_at,
                a.current_balance_cents AS account_balance_cents
         FROM debts d
         LEFT JOIN accounts a ON a.id = d.account_id
         WHERE ${debtScope.sql.replace(/\buser_id\b/g, "d.user_id").replace(/\bhousehold_id\b/g, "d.household_id")}`,
      )
      .bind(...debtScope.binds)
      .all<DebtRow>();
    // Sort by the resolved (live) balance, descending — the raw column can be
    // stale for account-linked debts, so ordering in SQL on it is unreliable.
    const debts = (res.results ?? [])
      .map(serialize)
      .sort((a, b) => b.balanceCents - a.balanceCents);
    return jsonPrivate({ debts });
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const createSchema = z.object({
  name:                  z.string().min(1).max(100),
  // Free-form (bounded): clients send varied values ("auto", "credit card",
  // …) that don't match debtTypeSchema's underscore enum, so a strict enum
  // would 400 real debt creation. Kept permissive but length-capped.
  type:                  z.string().max(50),
  balanceCents:          z.number().int().min(0).max(10_000_000_00),
  originalBalanceCents:  z.number().int().min(0).max(10_000_000_00),
  aprBasisPoints:        z.number().int().min(0).max(10_000),
  minPaymentCents:       z.number().int().min(1).max(1_000_000_00),
  payoffStrategy:        z.enum(["avalanche", "snowball"]).default("avalanche"),
  accountId:             z.string().uuid().nullable().optional(),
  // Freedom-classification override (migration 0074). "auto"/null = no
  // override (stored NULL); mirrors the web createDebt action's field.
  treatment:             z.enum(["auto", "payoff", "strategic"]).nullable().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const d = parsed.data;

  const env = await getEnvAsync();
  // Debts are a household-shared resource (migration 0010). The web createDebt
  // action stamps household_id; a REST INSERT that omits it leaves the debt
  // household_id=NULL → invisible to the partner's household-scoped GET. Mirror
  // the web action so mobile-created debts are shared too.
  const { householdId } = await getHouseholdKey(user.id, env);

  // Prevent attaching this debt to another user's account. The FK only
  // enforces existence; without this check a user could claim an
  // arbitrary accounts.id by guessing a UUID. Scope check matches what
  // the rest of the app does: caller must own the account directly. Also
  // snapshot the balance so account-linked debts created from mobile track the
  // live balance, exactly like the web createDebt action (was missing before).
  let startingBalanceCents: number | null = null;
  if (d.accountId) {
    const owns = await env.DB_CORE
      .prepare("SELECT current_balance_cents FROM accounts WHERE id = ? AND user_id = ? LIMIT 1")
      .bind(d.accountId, user.id)
      .first<{ current_balance_cents: number | null }>();
    if (!owns) return badRequest("Account not found");
    startingBalanceCents = owns.current_balance_cents != null ? Math.abs(owns.current_balance_cents) : null;
  }

  let id: string;
  try {
    id = await dbCreateDebt(env.DB_CORE, user.id, householdId, {
      name:                 d.name,
      type:                 d.type,
      balanceCents:         d.balanceCents,
      originalBalanceCents: d.originalBalanceCents,
      aprBasisPoints:       d.aprBasisPoints,
      minPaymentCents:      d.minPaymentCents,
      payoffStrategy:       d.payoffStrategy,
      accountId:            d.accountId ?? null,
      startingBalanceCents,
      treatment:            normalizeDebtTreatment(d.treatment),
    });
  } catch (err) {
    log.error("post_failed", { userId: user.id, name: d.name, err });
    return serverError();
  }

  void auditAction({
    userId: user.id, action: "debt.create", resourceType: "debt", resourceId: id, success: true,
  });
  return NextResponse.json({ id }, { status: 201 });
}
