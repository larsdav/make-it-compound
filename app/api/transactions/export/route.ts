import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { detectReadRateBurst } from "@/lib/anomaly";
import { NextRequest, NextResponse } from "next/server";
import { validateQuery } from "@/lib/validate";
import { transactionExportQuerySchema } from "@/schemas/api";
import type { R2Bucket } from "@cloudflare/workers-types";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { unauthorized, serverError, apiError } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";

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
  // Probe gzipped key first (current archive format), fall back to legacy
  // uncompressed key for objects written before the gzip rollout. Both
  // resolve to NDJSON on read because the gzip variant carries
  // Content-Encoding: gzip and R2's body stream auto-decompresses when
  // consumed via `.text()`.
  const gzKey = `archives/transactions/${userId}/${month}.ndjson.gz`;
  const rawKey = `archives/transactions/${userId}/${month}.ndjson`;
  let obj = await r2.get(gzKey);
  if (!obj) obj = await r2.get(rawKey);
  if (!obj) return [];
  const text = obj.httpMetadata?.contentEncoding === "gzip"
    ? await new Response(
        // Workers + DOM types for these streams disagree at the edges; the
        // runtime contract is correct (R2 body → DecompressionStream → text).
        (obj.body as unknown as ReadableStream).pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>) as unknown as ReadableStream,
      ).text()
    : await obj.text();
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
  if (!user) return unauthorized();

  const rl = rateLimit(`export:${user.id}`, 10, 60 * 60 * 1000);
  if (!rl.allowed) return apiError(429, "Export limit reached. Try again in an hour.", { code: "RATE_LIMITED" });

  const parsed = validateQuery(req.nextUrl.searchParams, transactionExportQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { month } = parsed.data;

  const [year, mon] = month.split("-").map(Number) as [number, number];
  const monthStart = `${year}-${String(mon).padStart(2, "0")}-01`;
  // Build the last-day-of-month in UTC. The previous `new Date(year, mon, 0)`
  // constructed a local-time Date, then `.toISOString()` re-emitted it in
  // UTC — on negative-offset hosts (Windows test runners) this shifted the
  // boundary forward a day and cut off the last day's transactions. Workers
  // happen to run in UTC so the bug only surfaced in tests.
  const monthEnd = new Date(Date.UTC(year, mon, 0)).toISOString().split("T")[0]!;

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
    return serverError("Could not load transactions.");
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
        // Plaid stores positive amount_cents for outflows (spend) and
        // negative for inflows (income). Standard accounting CSV
        // convention: spend negative, income positive — so flip the sign.
        // The old code did `t.amount_cents < 0 ? amount : -amount` but
        // `amount.toFixed(2)` already preserves sign, so income rows
        // (negative cents) ended up output as "-10.00" instead of "10.00",
        // making every single row negative.
        const absAmount = (Math.abs(t.amount_cents) / 100).toFixed(2);
        const signedAmount = t.amount_cents > 0 ? `-${absAmount}` : absAmount;
        return [
          t.date,
          t.merchant_name ?? t.name,
          signedAmount,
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
    return serverError("Failed to generate CSV export.");
  }
}
