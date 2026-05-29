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
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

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
  account_id:             string | null;
  created_at:             string;
}

function serialize(d: DebtRow) {
  return {
    id:                   d.id,
    name:                 d.name,
    type:                 d.type,
    balanceCents:         d.balance_cents,
    originalBalanceCents: d.original_balance_cents,
    aprBasisPoints:       d.apr_basis_points,
    minPaymentCents:      d.min_payment_cents,
    payoffStrategy:       d.payoff_strategy,
    accountId:            d.account_id,
    createdAt:            d.created_at,
  };
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT id, name, type, balance_cents, original_balance_cents,
                apr_basis_points, min_payment_cents, payoff_strategy,
                account_id, created_at
         FROM debts WHERE user_id = ?
         ORDER BY balance_cents DESC`,
      )
      .bind(user.id)
      .all<DebtRow>();
    return NextResponse.json({ debts: (res.results ?? []).map(serialize) });
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const createSchema = z.object({
  name:                  z.string().min(1).max(100),
  type:                  z.string().max(50),
  balanceCents:          z.number().int().min(0).max(10_000_000_00),
  originalBalanceCents:  z.number().int().min(0).max(10_000_000_00),
  aprBasisPoints:        z.number().int().min(0).max(10_000),
  minPaymentCents:       z.number().int().min(0).max(1_000_000_00),
  payoffStrategy:        z.enum(["avalanche", "snowball"]).default("avalanche"),
  accountId:             z.string().uuid().nullable().optional(),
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

  // Prevent attaching this debt to another user's account. The FK only
  // enforces existence; without this check a user could claim an
  // arbitrary accounts.id by guessing a UUID. Scope check matches what
  // the rest of the app does: caller must own the account directly.
  if (d.accountId) {
    const owns = await env.DB_CORE
      .prepare("SELECT 1 AS ok FROM accounts WHERE id = ? AND user_id = ? LIMIT 1")
      .bind(d.accountId, user.id)
      .first<{ ok: number }>();
    if (!owns) return badRequest("Account not found");
  }

  const id = crypto.randomUUID();
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO debts (id, user_id, name, type, balance_cents,
                            original_balance_cents, apr_basis_points,
                            min_payment_cents, payoff_strategy, account_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, user.id, d.name, d.type,
        d.balanceCents, d.originalBalanceCents,
        d.aprBasisPoints, d.minPaymentCents,
        d.payoffStrategy, d.accountId ?? null,
      )
      .run();
  } catch (err) {
    log.error("post_failed", { userId: user.id, name: d.name, err });
    return serverError();
  }

  void auditAction({
    userId: user.id, action: "debt.create", resourceType: "debt", resourceId: id, success: true,
  });
  return NextResponse.json({ id }, { status: 201 });
}
