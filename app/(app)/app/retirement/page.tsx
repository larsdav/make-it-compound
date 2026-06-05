// Retirement holdings & projection feature is paused. Route redirects to
// the accounts page so any stale bookmarks don't 404. Restore the file
// from git history when the feature is brought back.
import { redirect } from "next/navigation";

export default function RetirementPage(): never {
  redirect("/app/accounts");
}

/*
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { lookupMany } from "@/lib/funds/intelligence";
import { RetirementClient, type AccountWithHoldings, type HoldingRow } from "./RetirementClient";

export const metadata: Metadata = {
  title: "Retirement projection",
  robots: { index: false, follow: false },
};

interface InvestmentAccountRow {
  id: string;
  user_id: string;
  name: string;
  institution_name: string | null;
  subtype: string;
  current_balance_cents: number;
  plaid_item_id: string | null;
}

interface HoldingDbRow {
  id: string;
  account_id: string;
  symbol: string;
  shares: number;
  cost_basis_cents: number | null;
}

export default async function RetirementPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const scope = await getHouseholdReadScope(user.id, env);
  const acctSc = householdScopeSql(scope, "user_id");
  const holdSc = householdScopeSql(scope, "user_id");

  const [{ results: accounts }, { results: holdings }] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, name, institution_name, subtype,
                current_balance_cents, plaid_item_id
         FROM accounts
         WHERE ${acctSc.whereClause} AND type = 'investment'
         ORDER BY institution_name, name`,
      )
      .bind(...acctSc.binds)
      .all<InvestmentAccountRow>(),
    ledgerForUser(user.id, env)
      .prepare(
        `SELECT id, account_id, symbol, shares, cost_basis_cents
         FROM account_holdings
         WHERE ${holdSc.whereClause}
         ORDER BY symbol ASC`,
      )
      .bind(...holdSc.binds)
      .all<HoldingDbRow>(),
  ]);

  const symbols = (holdings ?? []).map((h) => h.symbol);
  const metrics = await lookupMany(symbols, env);

  const holdingsByAccount = new Map<string, HoldingRow[]>();
  for (const h of holdings ?? []) {
    const m = metrics.get(h.symbol) ?? null;
    const row: HoldingRow = {
      id: h.id,
      accountId: h.account_id,
      symbol: h.symbol,
      shares: h.shares,
      costBasisCents: h.cost_basis_cents,
      metrics: m
        ? {
            name: m.name,
            latestPriceCents: m.latestPriceCents,
            cagr10yBps: m.cagr10yBps,
            stdev10yBps: m.stdev10yBps,
            fetchStatus: m.fetchStatus,
          }
        : null,
    };
    const bucket = holdingsByAccount.get(h.account_id) ?? [];
    bucket.push(row);
    holdingsByAccount.set(h.account_id, bucket);
  }

  const data: AccountWithHoldings[] = (accounts ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    institutionName: a.institution_name,
    subtype: a.subtype,
    currentBalanceCents: a.current_balance_cents,
    isPlaidConnected: a.plaid_item_id !== null,
    holdings: holdingsByAccount.get(a.id) ?? [],
  }));

  return <RetirementClient accounts={data} />;
}
*/
