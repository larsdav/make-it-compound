import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { decryptAccountMask } from "@/lib/encryption";
import { detectReadRateBurst } from "@/lib/anomaly";
import { NextRequest, NextResponse } from "next/server";
import { validateQuery } from "@/lib/validate";
import { transactionExportQuerySchema } from "@/schemas/api";
import { r2GetPrivate, type R2SplitEnv } from "@/lib/r2-private";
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

async function loadFromArchive(env: R2SplitEnv, userId: string, month: string): Promise<ArchivedRow[]> {
  // Probe gzipped key first (current archive format), fall back to legacy
  // uncompressed key for objects written before the gzip rollout. Both
  // resolve to NDJSON on read because the gzip variant carries
  // Content-Encoding: gzip and R2's body stream auto-decompresses when
  // consumed via `.text()`. Each key probes the PRIVATE bucket first, then
  // the legacy public-bucket location for pre-segregation objects (LIFE-1).
  const gzKey = `archives/transactions/${userId}/${month}.ndjson.gz`;
  const rawKey = `archives/transactions/${userId}/${month}.ndjson`;
  let obj = await r2GetPrivate(env, gzKey);
  if (!obj) obj = await r2GetPrivate(env, rawKey);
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
  // Hoisted so the splits query below can reuse the same household scope.
  const scope = await getHouseholdReadScope(user.id, env);
  try {
    // Export includes every household member's transactions so the family
    // sees one combined ledger. R2 archive fallback still reads per-user
    // because archive files are stamped per user id at write time — we
    // merge across all members in the household.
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

    // Fall back to R2 cold storage when D1 has no rows AND the requested
    // month is older than the 24-month hot window. Archive files are
    // partitioned per user id, so iterate every household member.
    if (txns.length === 0 && isArchivedMonth(month)) {
      const perUser = await Promise.all(
        scope.userIds.map((uid) => loadFromArchive(env, uid, month)),
      );
      txns = perUser.flat();
    }
  } catch {
    return serverError("Could not load transactions.");
  }

  // Splits: a split parent has a NULL category_id, so without this its CSV
  // row would export with a blank Category and the breakdown would be lost.
  // Load splits for the exported parents and emit one CSV line per leg below.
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

  // Cross-DB hydrate: categories + accounts from compound-core — both queries
  // are independent of each other so run them in parallel.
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

  try {
    // Plaid stores positive amount_cents for outflows (spend) and negative
    // for inflows (income). Standard accounting CSV convention is spend
    // negative / income positive, so we flip the sign on output.
    const signed = (cents: number) => {
      const abs = (Math.abs(cents) / 100).toFixed(2);
      return cents > 0 ? `-${abs}` : abs;
    };
    // Spreadsheet formula-injection neutralization: a cell starting with
    // '=', '+', '-', '@', tab, or CR is evaluated as a formula when the CSV
    // is opened in Excel/Sheets, so an attacker-controlled merchant name or
    // note like "=HYPERLINK(...)" could execute on the user's machine.
    // Prefix such cells with a literal apostrophe (the standard mitigation —
    // renders as text). Applied to user/bank-controlled TEXT cells only; the
    // Amount column is derived from integer cents via signed() above and
    // MUST stay numeric-parsable (its leading '-' is a legitimate sign).
    const neutralize = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
    const rows = [
      ["Date", "Merchant", "Amount", "Category", "Account", "Pending", "Notes"],
      ...txns.flatMap((t) => {
        const acct = accMap.get(t.account_id) ?? null;
        const acctLabel = acct ? `${acct.name}${acct.mask ? ` ····${decryptAccountMask(acct.mask)}` : ""}` : "";
        const legs = splitsByParent.get(t.id);
        // Split parent → one CSV line per leg so the per-category breakdown
        // survives export. Each leg inherits the parent's date/merchant/account
        // and is tagged "(split)" in Notes so it's unambiguous in the sheet.
        if (legs && legs.length > 0) {
          return legs.map((leg) => [
            t.date,
            neutralize(t.merchant_name ?? t.name),
            signed(leg.amount_cents),
            neutralize(leg.category_id ? catMap.get(leg.category_id) ?? "" : ""),
            neutralize(acctLabel),
            t.pending === 1 ? "Yes" : "No",
            neutralize(leg.note ? `(split) ${leg.note}` : "(split)"),
          ]);
        }
        return [[
          t.date,
          neutralize(t.merchant_name ?? t.name),
          signed(t.amount_cents),
          neutralize(t.category_id ? catMap.get(t.category_id) ?? "" : ""),
          neutralize(acctLabel),
          t.pending === 1 ? "Yes" : "No",
          neutralize(t.notes ?? ""),
        ]];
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
