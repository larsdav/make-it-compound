/**
 * GET /api/transactions
 *
 * Cursor-paginated transaction list, filtered by the authenticated user.
 *
 * Query params:
 *   limit       max 100, default 50
 *   cursor      "<date>|<id>" from previous page's `nextCursor`
 *   from        YYYY-MM-DD (inclusive)
 *   to          YYYY-MM-DD (inclusive)
 *   account_id  UUID — filter to one connected account
 *   category_id UUID — filter to one category (or "uncategorized" for NULL)
 *   q           free-text — matches merchant / name via FTS5 (token prefix)
 *
 * Response:
 *   {
 *     transactions: Transaction[],
 *     nextCursor:   string | null,
 *   }
 *
 * Mobile + web both call this; do NOT use Next.js cache/revalidate hooks
 * here so the response shape is identical across clients.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { TransactionsResponse } from "@/schemas/api/responses";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbCreateManualTransaction } from "@/lib/mutations";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { r2Url } from "@/lib/r2-public-url";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { resolveTransactionMappings, type TransactionMapping } from "@/lib/budget-methods/mapping";
import { jsonPrivate } from "@/lib/http-cache";

const log = logger.child({ module: "api.transactions" });

// FTS5 query syntax is sharp — `"`, `*`, `:`, `-`, `(`, `)`, `^` are all
// operators. User input must be escaped before being passed to MATCH or
// SQLite returns a syntax error. Strategy: tokenize on whitespace, drop
// anything non-alphanumeric (preserves Unicode word characters), wrap each
// token in double quotes (FTS5 phrase syntax), and append `*` to the last
// token for prefix matching. Empty result → null so the caller can skip
// the WHERE clause entirely.
function toFtsPrefixQuery(raw: string): string | null {
  const tokens = raw
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  const quoted = tokens.map((t, i) =>
    i === tokens.length - 1 ? `"${t}"*` : `"${t}"`,
  );
  return quoted.join(" ");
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
  user_id:      string;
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
  is_manual:    number;
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const url = new URL(req.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return badRequest("Invalid query", parsed.error.flatten());

  const { limit, cursor, from, to, account_id, category_id, q } = parsed.data;

  const env = await getEnvAsync();

  // Household read scope: a member sees the WHOLE household's transactions
  // (web parity — the shared budget aggregates across members, so the list
  // must too). Solo users get `userIds = [self]`, which collapses to the old
  // single-user query. Reads union across member ids; mutations stay per-user
  // (gated below + server-side).
  const scope = await getHouseholdReadScope(user.id, env);
  const txnScope = householdScopeSql(scope, "user_id");

  // Build WHERE clauses dynamically. The household scope (user_id IN (...))
  // leads — the composite index (user_id, date DESC, id DESC) still drives
  // it. All other filters are AND-combined.
  const wheres: string[] = [txnScope.whereClause];
  const params: unknown[] = [...txnScope.binds];

  if (from) { wheres.push("date >= ?"); params.push(from); }
  if (to)   { wheres.push("date <= ?"); params.push(to); }
  if (account_id) { wheres.push("account_id = ?"); params.push(account_id); }
  if (category_id === "uncategorized") {
    wheres.push("category_id IS NULL");
  } else if (category_id) {
    wheres.push("category_id = ?"); params.push(category_id);
  }
  // Receipt line-item matches (2026-07-16): "protein shake" finds the Costco
  // charge whose RECEIPT lists one, even though the txn name never mentions
  // it. Cross-DB (attachments live in DB_CORE), so the ids are OR'd into the
  // ledger WHERE; the map also feeds the per-row `receiptItemMatch` hint.
  // Best-effort — a failure degrades to plain FTS.
  let receiptMatches = new Map<string, string>();
  if (q) {
    const { searchReceiptItems } = await import("@/lib/transactions/receipt-item-search");
    receiptMatches = await searchReceiptItems(env, scope.userIds, q).catch((err) => {
      log.warn("receipt_item_search_failed", { userId: user.id, err });
      return new Map<string, string>();
    });
  }
  if (q) {
    // FTS5 token-prefix match against transactions_fts (populated by triggers
    // on transactions). Avoids the LIKE scan when q is combined with date /
    // category filters — SQLite can only use one index per table, so the
    // composite (user_id, date DESC, id DESC) was previously beating any
    // hope of LIKE acceleration. Subquery returns the matching ids; the
    // outer composite index still drives ordering + pagination. Scoped to
    // the same household member set as the main query.
    const ftsQuery = toFtsPrefixQuery(q);
    const receiptIds = [...receiptMatches.keys()];
    if (ftsQuery && receiptIds.length > 0) {
      const ftsScope = householdScopeSql(scope, "user_id");
      wheres.push(
        `(id IN (SELECT transaction_id FROM transactions_fts WHERE transactions_fts MATCH ? AND ${ftsScope.whereClause})
          OR id IN (${receiptIds.map(() => "?").join(",")}))`,
      );
      params.push(ftsQuery, ...ftsScope.binds, ...receiptIds);
    } else if (ftsQuery) {
      const ftsScope = householdScopeSql(scope, "user_id");
      wheres.push(
        `id IN (SELECT transaction_id FROM transactions_fts WHERE transactions_fts MATCH ? AND ${ftsScope.whereClause})`,
      );
      params.push(ftsQuery, ...ftsScope.binds);
    } else if (receiptIds.length > 0) {
      wheres.push(`id IN (${receiptIds.map(() => "?").join(",")})`);
      params.push(...receiptIds);
    }
  }

  // Cursor pagination — keyset on (date desc, id desc). Encodes as
  // "<iso_date>|<uuid>".
  if (cursor) {
    const [cDate, cId] = cursor.split("|");
    if (!cDate || !cId) return badRequest("Invalid cursor");
    wheres.push("(date < ? OR (date = ? AND id < ?))");
    params.push(cDate, cDate, cId);
  }

  // limit + 1 to detect whether there's a next page without a separate count query
  params.push(limit + 1);

  let rows: TransactionRow[];
  try {
    const res = await ledgerForUser(user.id, env)
      .prepare(
        `SELECT id, user_id, date, merchant_name, name, amount_cents, category_id,
                account_id, notes, pending, merchant_logo_url, created_at, excluded_from_rate, is_manual
         FROM transactions
         WHERE ${wheres.join(" AND ")}
         ORDER BY date DESC, id DESC
         LIMIT ?`,
      )
      .bind(...params)
      .all<TransactionRow>();
    rows = res.results ?? [];
  } catch (err) {
    log.error("query_failed", { userId: user.id, err });
    return serverError();
  }

  let nextCursor: string | null = null;
  if (rows.length > limit) {
    rows = rows.slice(0, limit);
    const last = rows[rows.length - 1]!;
    nextCursor = `${last.date}|${last.id}`;
  }

  // Method bucket chips (web /app/transactions parity): for mapping-table
  // methods, resolve each page row's method assignment. Mapping rows persist
  // under the budget OWNER's user_id (Gap 2). Plan-ahead (inference-only)
  // and PYF (no transaction metadata, by design) skip. Best-effort — a
  // mapping failure never fails the list.
  let methodBuckets = new Map<string, TransactionMapping>();
  try {
    const methodCtx = await getMethodPageContext(env, user.id);
    const method = framedMethod(methodCtx);
    if (method === "zero_based" || method === "fifty_thirty_twenty" || method === "custom" || method === "envelope") {
      methodBuckets = await resolveTransactionMappings(
        env,
        methodCtx.budgetOwnerId,
        rows.map((r) => r.id),
        method,
      );
    }
  } catch (err) {
    log.warn("method_bucket_resolve_failed", { userId: user.id, err });
  }

  // Household attribution (web parity — the "Shared from X" badge): resolve
  // display name + avatar for every OTHER member so each of their rows can
  // carry an `owner` chip and render read-only. Best-effort — a profile
  // lookup failure just falls back to a generic "Household member" label and
  // never fails the list. Solo users skip the query entirely.
  const memberInfo = new Map<string, { id: string; name: string; avatarUrl: string | null }>();
  if (scope.isShared) {
    const otherIds = scope.userIds.filter((id) => id !== user.id);
    if (otherIds.length > 0) {
      try {
        const profs = await env.DB_CORE
          .prepare(
            `SELECT id, full_name, avatar_r2_key FROM profiles WHERE id IN (${otherIds.map(() => "?").join(",")})`,
          )
          .bind(...otherIds)
          .all<{ id: string; full_name: string | null; avatar_r2_key: string | null }>();
        for (const p of profs.results ?? []) {
          memberInfo.set(p.id, {
            id:        p.id,
            name:      p.full_name ?? "Household member",
            avatarUrl: p.avatar_r2_key ? r2Url(p.avatar_r2_key) : null,
          });
        }
      } catch (err) {
        log.warn("member_profiles_resolve_failed", { userId: user.id, err });
      }
    }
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
      isManual:     r.is_manual === 1,
      methodBucket: methodBuckets.get(r.id)?.bucketOrCategory ?? null,
      methodBucketId: methodBuckets.get(r.id)?.bucketOrCategoryId ?? null,
      // Why this row matched the search when the txn name doesn't say so —
      // the receipt line item that hit (2026-07-16). Null off-search.
      receiptItemMatch: receiptMatches.get(r.id) ?? null,
      // Non-null only for a sibling member's row — drives the attribution
      // chip + read-only treatment on the client.
      owner: r.user_id !== user.id
        ? (memberInfo.get(r.user_id) ?? { id: r.user_id, name: "Household member", avatarUrl: null })
        : null,
    })),
    nextCursor,
  } satisfies TransactionsResponse;
  // Short fresh window: the list mutates often (categorize, splits), so 30s
  // fresh + SWR gives back-nav/re-mount the instant-paint win without serving
  // stale rows for long. In-app refreshes invalidate via TanStack Query.
  return jsonPrivate(body, { maxAge: 30 });
}

// ── POST: create a manual transaction ────────────────────────────────────────
//
// Mobile parity for `createTransaction` in app/(app)/actions.ts. Manual
// transactions live in DB_LEDGER alongside Plaid-synced ones, but with
// `is_manual = 1` so the sync flow never mutates them.

const createSchema = z.object({
  date:       z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name:       z.string().min(1).max(200),
  amount:     z.string().regex(/^\d*\.?\d{0,2}$/),
  accountId:  z.string().uuid(),
  categoryId: z.string().uuid().nullable().optional(),
  notes:      z.string().max(500).optional().default(""),
  isIncome:   z.boolean().optional().default(false),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const input = parsed.data;

  const amountCents = Math.round(parseFloat(input.amount || "0") * 100);
  // Sign convention: income is stored as a negative amount_cents (matches
  // the existing createTransaction Server Action).
  const signed = input.isIncome ? -amountCents : amountCents;

  const env    = await getEnvAsync();

  // Ownership guards — mirror the web createTransaction action (TXN-8):
  // account/category ids must resolve within the caller's household scope, or
  // a forged request could attach rows to another user's account. Same stable
  // codes as the web action — never rename (mobile contract).
  const scope = await getHouseholdReadScope(user.id, env);
  const idOwnedByScope = async (table: "accounts" | "categories", idToCheck: string): Promise<boolean> => {
    const userPh = scope.userIds.map(() => "?").join(",");
    const row = await env.DB_CORE
      .prepare(`SELECT 1 AS hit FROM ${table} WHERE id = ? AND user_id IN (${userPh}) LIMIT 1`)
      .bind(idToCheck, ...scope.userIds)
      .first<{ hit: number }>();
    return !!row;
  };
  if (!(await idOwnedByScope("accounts", input.accountId))) {
    return apiError(400, "That account wasn't found. Pick one of your accounts.", { code: "account_not_found" });
  }
  if (input.categoryId && !(await idOwnedByScope("categories", input.categoryId))) {
    return apiError(400, "That category wasn't found. Pick one of your categories.", { code: "category_not_found" });
  }

  const ledger = openWriteSession(ledgerForUser(user.id, env));
  let id: string;
  try {
    id = await dbCreateManualTransaction(ledger, {
      userId:      user.id,
      date:        input.date,
      name:        input.name,
      amountCents: signed,
      categoryId:  input.categoryId ?? null,
      accountId:   input.accountId,
      notes:       input.notes || null,
    });
  } catch (err) {
    log.error("insert_failed", { userId: user.id, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "transaction.create",
    resourceType: "transaction",
    resourceId:   id,
    success:      true,
  });
  await flushBookmark(ledger);

  // Mirror the web Server Action + bulk route: a new manual transaction shifts
  // recurring/bills/income detection and the dashboard cashflow/prev-month
  // aggregates, so bust the transaction-derived caches. Without this, a mobile
  // create left those caches stale until their TTL (up to 6h for the dashboard
  // aggregates) — a web↔mobile parity gap.
  await invalidateRecurringCaches(user.id, env);

  return NextResponse.json({ id }, { status: 201 });
}
