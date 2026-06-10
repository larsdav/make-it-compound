/**
 * GET /api/coach/clients/[clientId]/transactions
 *
 * Read-only coach view of one client's transaction list — same query
 * params, cursor pagination, FTS search, and response shape as the client's
 * own GET /api/transactions, with the subject user swapped to the client.
 * There is deliberately no write counterpart: coaches can never mutate
 * client data (no PATCH, no recategorize).
 *
 * Gate: real active coach connection only (admin bypass refused, matching
 * the other mobile coach mirrors). Access is logged to coach_access_log.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { ledgerForUser } from "@/lib/db/ledger";
import { logger } from "@/lib/log";
import type { TransactionsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.client-transactions" });

// Same FTS5 escaping strategy as GET /api/transactions — tokenize, strip
// non-word chars, quote each token, prefix-match the last.
function toFtsPrefixQuery(raw: string): string | null {
  const tokens = raw
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t, i) => (i === tokens.length - 1 ? `"${t}"*` : `"${t}"`)).join(" ");
}

const querySchema = z.object({
  limit:       z.coerce.number().int().min(1).max(100).default(50),
  cursor:      z.string().optional(),
  from:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  account_id:  z.string().uuid().optional(),
  category_id: z.union([z.string().uuid(), z.literal("uncategorized")]).optional(),
  q:           z.string().max(100).optional(),
});

interface TransactionRow {
  id:           string;
  date:         string;
  merchant_name: string | null;
  name:         string;
  amount_cents: number;
  category_id:  string | null;
  account_id:   string;
  notes:        string | null;
  pending:      number;
  merchant_logo_url: string | null;
  created_at:   string;
  excluded_from_rate: number;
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

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return badRequest("Invalid query", parsed.error.flatten());
  const { limit, cursor, from, to, account_id, category_id, q } = parsed.data;

  const wheres: string[] = ["user_id = ?"];
  const params: unknown[] = [clientId];

  if (from) { wheres.push("date >= ?"); params.push(from); }
  if (to)   { wheres.push("date <= ?"); params.push(to); }
  if (account_id) { wheres.push("account_id = ?"); params.push(account_id); }
  if (category_id === "uncategorized") {
    wheres.push("category_id IS NULL");
  } else if (category_id) {
    wheres.push("category_id = ?"); params.push(category_id);
  }
  if (q) {
    const ftsQuery = toFtsPrefixQuery(q);
    if (ftsQuery) {
      wheres.push(
        "id IN (SELECT transaction_id FROM transactions_fts WHERE user_id = ? AND transactions_fts MATCH ?)",
      );
      params.push(clientId, ftsQuery);
    }
  }
  if (cursor) {
    const [cDate, cId] = cursor.split("|");
    if (!cDate || !cId) return badRequest("Invalid cursor");
    wheres.push("(date < ? OR (date = ? AND id < ?))");
    params.push(cDate, cDate, cId);
  }
  params.push(limit + 1);

  const env = await getEnvAsync();
  let rows: TransactionRow[];
  try {
    const res = await ledgerForUser(clientId, env)
      .prepare(
        `SELECT id, date, merchant_name, name, amount_cents, category_id,
                account_id, notes, pending, merchant_logo_url, created_at, excluded_from_rate
         FROM transactions
         WHERE ${wheres.join(" AND ")}
         ORDER BY date DESC, id DESC
         LIMIT ?`,
      )
      .bind(...params)
      .all<TransactionRow>();
    rows = res.results ?? [];
  } catch (err) {
    log.error("query_failed", { userId: user.id, clientId, err });
    return serverError();
  }

  void logCoachAccess({
    coachId:    user.id,
    customerId: clientId,
    action:     "transactions.view",
    metadata:   { route: "api/coach/clients/[clientId]/transactions" },
  });

  let nextCursor: string | null = null;
  if (rows.length > limit) {
    rows = rows.slice(0, limit);
    const last = rows[rows.length - 1]!;
    nextCursor = `${last.date}|${last.id}`;
  }

  const body = {
    transactions: rows.map((r) => ({
      id:           r.id,
      date:         r.date,
      merchantName: r.merchant_name,
      name:         r.name,
      amountCents:  r.amount_cents,
      categoryId:   r.category_id,
      accountId:    r.account_id,
      notes:        r.notes,
      pending:      r.pending === 1,
      logoUrl:      r.merchant_logo_url,
      createdAt:    r.created_at,
      excludedFromRate: r.excluded_from_rate === 1,
    })),
    nextCursor,
  } satisfies TransactionsResponse;
  return NextResponse.json(body);
}
