/**
 * GET /api/funds/holdings?account_id=<uuid>
 *
 * Returns the caller's holdings for a single investment account along
 * with the cached fund metrics for each symbol (so the UI can render the
 * projection client-side without a second round-trip).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { lookupMany } from "@/lib/funds/intelligence";

const QuerySchema = z.object({
  account_id: z.string().uuid(),
});

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = QuerySchema.safeParse({
    account_id: req.nextUrl.searchParams.get("account_id") ?? "",
  });
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 });

  const env = await getEnvAsync();

  // Holdings live in compound-ledger. Filter strictly by the caller's
  // user_id — the account_id is supplied by the client; we don't trust it
  // for ownership, just for filtering within already-owned rows.
  type HoldingRow = {
    id: string;
    symbol: string;
    shares: number;
    cost_basis_cents: number | null;
    notes: string | null;
  };
  const { results } = await env.DB_LEDGER
    .prepare(
      `SELECT id, symbol, shares, cost_basis_cents, notes
       FROM account_holdings
       WHERE user_id = ? AND account_id = ?
       ORDER BY symbol ASC`,
    )
    .bind(user.id, parsed.data.account_id)
    .all<HoldingRow>();

  const rows = results ?? [];
  const symbols = rows.map((r) => r.symbol);
  const metricsBySymbol = await lookupMany(symbols, env);

  return NextResponse.json({
    holdings: rows.map((r) => {
      const m = metricsBySymbol.get(r.symbol) ?? null;
      return {
        id: r.id,
        symbol: r.symbol,
        shares: r.shares,
        costBasisCents: r.cost_basis_cents,
        notes: r.notes,
        metrics: m
          ? {
              name: m.name,
              assetType: m.assetType,
              latestPriceCents: m.latestPriceCents,
              cagr10yBps: m.cagr10yBps,
              stdev10yBps: m.stdev10yBps,
              fetchStatus: m.fetchStatus,
              lastRefreshedAt: m.lastRefreshedAt,
            }
          : null,
      };
    }),
  });
}
