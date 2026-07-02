/**
 * GET /api/transactions/export-pdf?month=YYYY-MM
 *
 * Server-rendered PDF version of the monthly transaction report. Replaces
 * the client-side jsPDF generator in [TransactionsActionsMenu](app/(app)/app/transactions/ActionsMenu.tsx)
 * — removes ~500 KB from the client bundle.
 *
 * Mirrors the CSV export at /api/transactions/export for data loading:
 * household-scoped, falls back to R2 archive past the 24-month hot window.
 */

import { NextRequest, NextResponse } from "next/server";
import { r2GetPrivate, type R2SplitEnv } from "@/lib/r2-private";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { decryptAccountMask } from "@/lib/encryption";
import { detectReadRateBurst } from "@/lib/anomaly";
import { validateQuery } from "@/lib/validate";
import { transactionExportQuerySchema } from "@/schemas/api";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { unauthorized, serverError } from "@/lib/api-error";
import { renderHtmlToPdf } from "@/lib/pdf/render";
import { renderTransactionsMonthlyHtml } from "@/lib/pdf/templates";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.transactions.export-pdf" });

const HOT_WINDOW_MONTHS = 24;

function isArchivedMonth(month: string): boolean {
  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - HOT_WINDOW_MONTHS, 1))
    .toISOString().slice(0, 7);
  return month <= cutoff;
}

interface ArchivedRow {
  id:             string;
  date:           string;
  name:           string;
  merchant_name:  string | null;
  amount_cents:   number;
  pending:        number;
  notes:          string | null;
  category_id:    string | null;
  account_id:     string;
}

async function loadFromArchive(env: R2SplitEnv, userId: string, month: string): Promise<ArchivedRow[]> {
  const gzKey = `archives/transactions/${userId}/${month}.ndjson.gz`;
  const rawKey = `archives/transactions/${userId}/${month}.ndjson`;
  let obj = await r2GetPrivate(env, gzKey);
  if (!obj) obj = await r2GetPrivate(env, rawKey);
  if (!obj) return [];
  const text = obj.httpMetadata?.contentEncoding === "gzip"
    ? await new Response(
        (obj.body as unknown as ReadableStream).pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>) as unknown as ReadableStream,
      ).text()
    : await obj.text();
  const out: ArchivedRow[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { out.push(JSON.parse(line) as ArchivedRow); } catch { /* skip */ }
  }
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return out;
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = validateQuery(req.nextUrl.searchParams, transactionExportQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { month } = parsed.data;

  const [year, mon] = month.split("-").map(Number) as [number, number];
  const monthStart = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd = new Date(Date.UTC(year, mon, 0)).toISOString().split("T")[0]!;
  const monthLabel = new Date(Date.UTC(year, mon - 1, 1))
    .toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

  const env = await getEnvAsync();

  type RawTxn = {
    id: string; date: string; name: string; merchant_name: string | null;
    amount_cents: number; pending: number; notes: string | null;
    category_id: string | null; account_id: string;
  };

  let txns: RawTxn[];
  // Hoisted so the splits query below can reuse the same household scope.
  const scope = await getHouseholdReadScope(user.id, env);
  try {
    const txnSc = householdScopeSql(scope, "user_id");
    const res = await ledgerForUser(user.id, env)
      .prepare(
        `SELECT id, date, name, merchant_name, amount_cents, pending, notes,
                category_id, account_id
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?
         ORDER BY date DESC, created_at DESC
         LIMIT 5000`,
      )
      .bind(...txnSc.binds, monthStart, monthEnd)
      .all<RawTxn>();
    txns = res.results ?? [];

    if (txns.length === 0 && isArchivedMonth(month)) {
      const perUser = await Promise.all(
        scope.userIds.map((uid) => loadFromArchive(env, uid, month)),
      );
      txns = perUser.flat();
    }
  } catch {
    return serverError("Could not load transactions.");
  }

  // Splits: a split parent has a NULL category_id; emit one PDF line per leg
  // so the per-category breakdown survives export (mirrors the CSV export).
  type ExportSplit = { category_id: string | null; amount_cents: number; note: string | null };
  const splitsByParent = new Map<string, ExportSplit[]>();
  const txnIds = txns.map((t) => t.id);
  if (txnIds.length > 0) {
    const splitSc = householdScopeSql(scope, "user_id");
    for (let i = 0; i < txnIds.length; i += 500) {
      const chunk = txnIds.slice(i, i + 500);
      const ph = chunk.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT transaction_id, category_id, amount_cents, note
           FROM transaction_splits
           WHERE ${splitSc.whereClause} AND transaction_id IN (${ph})
           ORDER BY rowid ASC`,
        )
        .bind(...splitSc.binds, ...chunk)
        .all<{ transaction_id: string; category_id: string | null; amount_cents: number; note: string | null }>();
      for (const s of results ?? []) {
        const arr = splitsByParent.get(s.transaction_id) ?? [];
        arr.push({ category_id: s.category_id, amount_cents: s.amount_cents, note: s.note });
        splitsByParent.set(s.transaction_id, arr);
      }
    }
  }

  const splitCatIds = Array.from(splitsByParent.values()).flat().map((s) => s.category_id);
  const catIds = Array.from(new Set([
    ...txns.map((t) => t.category_id),
    ...splitCatIds,
  ].filter((x): x is string => !!x)));
  const accountIds = Array.from(new Set(txns.map((t) => t.account_id)));
  const catMap = new Map<string, string>();
  const accMap = new Map<string, { name: string; mask: string | null }>();

  const catPh = catIds.map(() => "?").join(",");
  const accPh = accountIds.map(() => "?").join(",");
  const [catRes, accRes] = await Promise.all([
    catIds.length > 0
      ? env.DB_CORE.prepare(`SELECT id, name FROM categories WHERE id IN (${catPh})`).bind(...catIds).all<{ id: string; name: string }>()
      : Promise.resolve({ results: [] as { id: string; name: string }[] }),
    accountIds.length > 0
      ? env.DB_CORE.prepare(`SELECT id, name, mask FROM accounts WHERE id IN (${accPh})`).bind(...accountIds).all<{ id: string; name: string; mask: string | null }>()
      : Promise.resolve({ results: [] as { id: string; name: string; mask: string | null }[] }),
  ]);
  for (const c of catRes.results ?? []) catMap.set(c.id, c.name);
  for (const a of accRes.results ?? []) accMap.set(a.id, { name: a.name, mask: a.mask });

  void detectReadRateBurst({
    userId: user.id,
    rowCount: txns.length,
    resource: "transaction",
    ip: req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
    userAgent: req.headers.get("user-agent"),
  });

  let totalIncomeCents = 0;
  let totalSpendCents = 0;
  for (const t of txns) {
    if (t.amount_cents > 0) totalSpendCents += t.amount_cents;
    else totalIncomeCents += -t.amount_cents;
  }

  const rows = txns.flatMap((t) => {
    const acct = accMap.get(t.account_id) ?? null;
    const accountLabel = acct
      ? `${acct.name}${acct.mask ? ` ····${decryptAccountMask(acct.mask)}` : ""}`
      : "—";
    const legs = splitsByParent.get(t.id);
    // Split parent → one row per leg so the category breakdown is preserved.
    if (legs && legs.length > 0) {
      return legs.map((leg) => ({
        date: t.date,
        merchantOrName: `${t.merchant_name ?? t.name} (split)`,
        categoryName: leg.category_id ? catMap.get(leg.category_id) ?? "Uncategorized" : "Uncategorized",
        accountLabel,
        amountCents: leg.amount_cents,
      }));
    }
    return [{
      date: t.date,
      merchantOrName: t.merchant_name ?? t.name,
      categoryName: t.category_id ? catMap.get(t.category_id) ?? "Uncategorized" : "Uncategorized",
      accountLabel,
      amountCents: t.amount_cents,
    }];
  });

  const html = renderTransactionsMonthlyHtml({
    month,
    monthLabel,
    totalIncomeCents,
    totalSpendCents,
    transactions: rows,
  });

  try {
    const pdf = await renderHtmlToPdf(env, html, { format: "A4" });
    return new NextResponse(pdf as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="make-it-compound-${month}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    log.error("render_failed", { err: e });
    return serverError("Could not generate PDF.");
  }
}
