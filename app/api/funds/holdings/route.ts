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
import { ledgerForUser } from "@/lib/db/ledger";
import { lookupMany } from "@/lib/funds/intelligence";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { unauthorized, badRequest, apiError } from "@/lib/api-error";

const QuerySchema = z.object({
  account_id: z.string().uuid(),
});

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = QuerySchema.safeParse({
    account_id: req.nextUrl.searchParams.get("account_id") ?? "",
  });
  if (!parsed.success) return badRequest("invalid_request", parsed.error.issues);

  const env = await getEnvAsync();

  // Compound Plus gate — investment analysis is a Plus feature.
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Investment analysis is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  // Holdings live in compound-ledger. Filter strictly by the caller's
  // user_id — the account_id is supplied by the client; we don't trust it
  // for ownership, just for filtering within already-owned rows.
  type HoldingRow = {
    id: string;
    symbol: string;
    shares: number;
    cost_basis_cents: number | null;
    notes: string | null;
    source: string | null;
    institution_price_cents: number | null;
    institution_value_cents: number | null;
    last_synced_at: string | null;
  };
  const { results } = await ledgerForUser(user.id, env)
    .prepare(
      `SELECT id, symbol, shares, cost_basis_cents, notes,
              source, institution_price_cents, institution_value_cents,
              last_synced_at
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
      // Effective current price: prefer the Plaid-synced institution price
      // (authoritative for connected holdings), fall back to the FMP market
      // cache. Mirrors the web /app/retirement page so the two never diverge.
      const marketPriceCents = m?.latestPriceCents ?? null;
      const priceCents = r.institution_price_cents ?? marketPriceCents;
      const priceSource =
        r.institution_price_cents != null ? "plaid" : marketPriceCents != null ? "market" : null;
      const currentValueCents =
        r.institution_value_cents ??
        (priceCents != null ? Math.round(r.shares * priceCents) : null);
      return {
        id: r.id,
        symbol: r.symbol,
        shares: r.shares,
        costBasisCents: r.cost_basis_cents,
        notes: r.notes,
        priceCents,
        priceSource,
        currentValueCents,
        lastSyncedAt: r.last_synced_at,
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
