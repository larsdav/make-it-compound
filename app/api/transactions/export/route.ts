import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { detectReadRateBurst } from "@/lib/anomaly";
import { NextRequest, NextResponse } from "next/server";
import { validateQuery } from "@/lib/validate";
import { transactionExportQuerySchema } from "@/schemas/api";
import type { R2Bucket } from "@cloudflare/workers-types";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

// Months at or before this cutoff have been moved to R2 by the nightly
// archive job. Keep in sync with TRANSACTION_HOT_WINDOW_MONTHS in
// src/workers/cron/daily.ts.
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

async function loadFromArchive(r2: R2Bucket, userId: string, month: string): Promise<ArchivedRow[]> {
  const key = `archives/transactions/${userId}/${month}.ndjson`;
  const obj = await r2.get(key);
  if (!obj) return [];
  const text = await obj.text();
  const out: ArchivedRow[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as ArchivedRow;
      out.push(r);
    } catch {
      // skip malformed line — don't fail the whole export
    }
  }
  // Match the D1 order: newest first
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return out;
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = validateQuery(req.nextUrl.searchParams, transactionExportQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { month } = parsed.data;

  const [year, mon] = month.split("-").map(Number) as [number, number];
  const monthStart = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd = new Date(year, mon, 0).toISOString().split("T")[0]!;

  const env = await getEnvAsync();

  type RawTxn = {
    id: string;
    date: string;
    name: string;
    merchant_name: string | null;
    amount_cents: number;
    pending: number;
    notes: string | null;
    category_id: string | null;
    account_id: string;
  };

  let txns: RawTxn[];
  try {
    // Export includes every household member's transactions so the family
    // sees one combined ledger. R2 archive fallback still reads per-user
    // because archive files are stamped per user id at write time — we
    // merge across all members in the household.
    const scope = await getHouseholdReadScope(user.id, env);
    const txnSc = householdScopeSql(scope, "user_id");
    const res = await env.DB_LEDGER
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

    // Fall back to R2 cold storage when D1 has no rows AND the requested
    // month is older than the 24-month hot window. Archive files are
    // partitioned per user id, so iterate every household member.
    if (txns.length === 0 && isArchivedMonth(month)) {
      const perUser = await Promise.all(
        scope.userIds.map((uid) => loadFromArchive(env.R2, uid, month)),
      );
      txns = perUser.flat();
    }
  } catch {
    return NextResponse.json({ error: "Could not load transactions." }, { status: 500 });
  }

  // Cross-DB hydrate: categories + accounts from compound-core — both queries
  // are independent of each other so run them in parallel.
  const catIds = Array.from(new Set(txns.map((t) => t.category_id).filter((x): x is string => !!x)));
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

  try {
    const rows = [
      ["Date", "Merchant", "Amount", "Category", "Account", "Pending", "Notes"],
      ...txns.map((t) => {
        const catName = t.category_id ? catMap.get(t.category_id) ?? "" : "";
        const acct = accMap.get(t.account_id) ?? null;
        const amount = (t.amount_cents / 100).toFixed(2);
        return [
          t.date,
          t.merchant_name ?? t.name,
          t.amount_cents < 0 ? amount : `-${amount}`,
          catName,
          acct ? `${acct.name}${acct.mask ? ` ····${decryptAccountMask(acct.mask)}` : ""}` : "",
          t.pending === 1 ? "Yes" : "No",
          t.notes ?? "",
        ];
      }),
    ];

    const csv = rows.map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="transactions-${month}.csv"`,
      },
    });
  } catch {
    return NextResponse.json({ error: "Failed to generate CSV export." }, { status: 500 });
  }
}
