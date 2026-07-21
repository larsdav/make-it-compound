import { brand } from "@/lib/brand";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { decryptAccountMask, decryptHomeValueAddress, isEncrypted } from "@/lib/encryption";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import AccountsManager from "./AccountsManager";
import ConnectBankHeaderButton from "./ConnectBankHeaderButton";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Card from "@/components/ui/Card";
import { fmtCents, fmtCentsShort, fmtDelta } from "@/lib/format";
import { Sparkline } from "@/components/app/Sparkline";
import { computeNetWorthFromAccounts } from "@/schemas/domain/account";
import { isHomeValueEnabled } from "@/lib/home-value";
import { isPlusTier } from "@/lib/billing/tier";

export const metadata: Metadata = {
  title: "Accounts",
  robots: { index: false, follow: false },
};

interface AccountRow {
  id: string;
  user_id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string;
  institution_name: string | null;
  current_balance_cents: number;
  available_balance_cents: number | null;
  is_manual: number;
  plaid_item_id: string | null;
  home_value_provider: string | null;
  home_value_auto_sync: number;
  home_value_is_manual_override: number;
  home_value_last_synced_at: string | null;
  home_value_address_encrypted: string | null;
  tax_treatment: string | null;
}

interface PlaidItemRow {
  id: string;
  user_id: string;
  institution_name: string | null;
  status: string;
  last_synced_at: string | null;
  transactions_update_status: string | null;
}

export default async function AccountsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  // Household-aware read scope: when the caller is a member, fetch the
  // union of every household member's accounts so a member who hasn't
  // connected their own bank still sees the household's accounts. The
  // mutation paths (delete account, edit mask, etc.) live in
  // AccountsManager and keep their own per-user gating so a member
  // can't change the owner's records.
  const scope = await getHouseholdReadScope(user.id, env);
  const accountsScope    = householdScopeSql(scope, "user_id");
  const plaidItemsScope  = householdScopeSql(scope, "user_id");
  const txnScope         = householdScopeSql(scope, "user_id");

  // Capture time once. Date.now() is intentional here — server components
  // on Cloudflare workers are not cached; each invocation IS a fresh render
  // and time is part of the request input.
  // eslint-disable-next-line react-hooks/purity -- server component
  const nowMs = Date.now();
  const thirtyDaysAgoIso = new Date(nowMs - 29 * 86400000).toISOString().split("T")[0]!;
  const todayIso = new Date(nowMs).toISOString().split("T")[0]!;

  // Profile name lookup runs in parallel with the data queries. Other
  // household members' display names label shared rows; the current user
  // is omitted.
  const otherIds = scope.isShared ? scope.userIds.filter((id) => id !== user.id) : [];
  const profilesPromise = otherIds.length > 0
    ? env.DB_CORE
        .prepare(`SELECT id, full_name FROM profiles WHERE id IN (${otherIds.map(() => "?").join(",")})`)
        .bind(...otherIds)
        .all<{ id: string; full_name: string | null }>()
    : Promise.resolve({ results: [] as { id: string; full_name: string | null }[] });

  // Automatic home valuation (AVM) is a Compound Plus feature — kick the tier
  // lookup off now so it resolves alongside the main account queries instead of
  // adding its latency serially below.
  const isPlusPromise = isPlusTier(user.id, env);

  const [{ results: accounts }, { results: plaidItems }, { results: txnRows }, { results: profiles }] = await Promise.all([
    env.DB_CORE
      .prepare(
        // Hide accounts whose Plaid Item is disconnected — when the user
        // removes a bank we keep the rows for historical transactions but
        // they shouldn't surface on the live accounts page (or net-worth
        // math). Manual accounts (plaid_item_id IS NULL) are always shown.
        `SELECT id, user_id, name, mask, type, subtype, institution_name,
                current_balance_cents, available_balance_cents, is_manual,
                plaid_item_id, home_value_provider, home_value_auto_sync,
                home_value_is_manual_override, home_value_last_synced_at,
                home_value_address_encrypted, tax_treatment
         FROM accounts
         WHERE ${accountsScope.whereClause}
           AND (
             plaid_item_id IS NULL
             OR plaid_item_id NOT IN (
               SELECT id FROM plaid_items
               WHERE ${plaidItemsScope.whereClause} AND status = 'disconnected'
             )
           )
         ORDER BY institution_name, type, name`,
      )
      .bind(...accountsScope.binds, ...plaidItemsScope.binds)
      .all<AccountRow>(),
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, institution_name, status, last_synced_at, transactions_update_status
         FROM plaid_items WHERE ${plaidItemsScope.whereClause} AND status != 'disconnected'
         ORDER BY created_at DESC`,
      )
      .bind(...plaidItemsScope.binds)
      .all<PlaidItemRow>(),
    ledgerForUser(user.id, env)
      .prepare(
        `SELECT account_id, date, SUM(amount_cents) AS amt
         FROM transactions
         WHERE ${txnScope.whereClause} AND date >= ? AND date <= ?
         GROUP BY account_id, date`,
      )
      .bind(...txnScope.binds, thirtyDaysAgoIso, todayIso)
      .all<{ account_id: string; date: string; amt: number }>(),
    profilesPromise,
  ]);

  const memberNames: Record<string, string> = {};
  for (const p of profiles ?? []) {
    if (p.full_name) memberNames[p.id] = p.full_name;
  }

  // dateSeries: ordered list of YYYY-MM-DD across the 30-day window.
  const dateSeries: string[] = [];
  for (let i = 29; i >= 0; i--) {
    dateSeries.push(new Date(nowMs - i * 86400000).toISOString().split("T")[0]!);
  }
  const txnsByAccount: Map<string, Map<string, number>> = new Map();
  for (const r of txnRows ?? []) {
    let m = txnsByAccount.get(r.account_id);
    if (!m) { m = new Map(); txnsByAccount.set(r.account_id, m); }
    m.set(r.date, r.amt);
  }
  function balanceSeries(accountId: string, currentBalance: number): number[] {
    const byDate = txnsByAccount.get(accountId) ?? new Map<string, number>();
    // Walk backwards from today's balance, adding back each day's net txn
    // amount to recover the prior day's ending balance.
    const series = new Array<number>(dateSeries.length);
    let bal = currentBalance;
    for (let i = dateSeries.length - 1; i >= 0; i--) {
      series[i] = bal;
      const todaysNet = byDate.get(dateSeries[i]!) ?? 0;
      bal = bal + todaysNet;
    }
    return series;
  }

  // Last-synced lookup per Plaid item, used to stamp account rows.
  const plaidItemMap = new Map<string, { last_synced_at: string | null; status: string }>();
  for (const it of plaidItems ?? []) {
    plaidItemMap.set(it.id, { last_synced_at: it.last_synced_at, status: it.status });
  }

  // Latest AVM estimate per linked property account (for the range + as-of the
  // home-value panel renders). Only when the integration is on and there are
  // linked properties — a small, bounded set.
  const hvEnabled = isHomeValueEnabled();
  // Automatic home valuation (AVM) is a Compound Plus feature — base users keep
  // manual property entry but the auto-estimate affordances show the paywall.
  const isPlus = await isPlusPromise;
  const linkedPropertyIds = hvEnabled
    ? accounts.filter((a) => a.home_value_provider != null).map((a) => a.id)
    : [];
  const latestEstimateByAccount = new Map<
    string,
    { valueCents: number; rangeLowCents: number | null; rangeHighCents: number | null; asOf: string }
  >();
  if (linkedPropertyIds.length > 0) {
    const ph = linkedPropertyIds.map(() => "?").join(",");
    const { results: estRows } = await env.DB_CORE
      .prepare(
        `SELECT account_id, value_cents, range_low_cents, range_high_cents, as_of
         FROM home_value_estimates
         WHERE account_id IN (${ph})
         ORDER BY created_at DESC`,
      )
      .bind(...linkedPropertyIds)
      .all<{ account_id: string; value_cents: number; range_low_cents: number | null; range_high_cents: number | null; as_of: string }>();
    // First row per account is the newest (ordered DESC).
    for (const r of estRows ?? []) {
      if (!latestEstimateByAccount.has(r.account_id)) {
        latestEstimateByAccount.set(r.account_id, {
          valueCents: r.value_cents,
          rangeLowCents: r.range_low_cents,
          rangeHighCents: r.range_high_cents,
          asOf: r.as_of,
        });
      }
    }
  }

  // Decrypt a property's stored address; a malformed/foreign-keyed row must
  // never 500 the whole accounts page, so fall back to null. decrypt() does
  // NOT throw for the home_value_address domain — on failure it returns the
  // stored ciphertext — so the isEncrypted check (not the try/catch) is what
  // hides a failed decrypt instead of leaking `enc:v1:…` into the UI.
  const safeAddress = (enc: string | null): string | null => {
    if (!enc) return null;
    try {
      const addr = decryptHomeValueAddress(enc);
      return isEncrypted(addr) ? null : addr;
    } catch { return null; }
  };

  const list = accounts.map((a) => ({
    ...a,
    is_manual: a.is_manual === 1,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
    address: safeAddress(a.home_value_address_encrypted),
    sparkline: balanceSeries(a.id, a.current_balance_cents),
    last_synced_at: a.plaid_item_id ? plaidItemMap.get(a.plaid_item_id)?.last_synced_at ?? null : null,
    homeValue: a.home_value_provider
      ? {
          provider: a.home_value_provider,
          autoSync: a.home_value_auto_sync === 1,
          isManualOverride: a.home_value_is_manual_override === 1,
          lastSyncedAt: a.home_value_last_synced_at,
          latestEstimate: latestEstimateByAccount.get(a.id) ?? null,
        }
      : null,
  }));
  const { assetsCents: totalAssets, debtsCents: totalDebt, netWorthCents: netWorth } =
    computeNetWorthFromAccounts(
      list.map((a) => ({ type: a.type, subtype: a.subtype, balanceCents: a.current_balance_cents })),
    );

  // 30-day net-worth series: sum each day's reconstructed per-account balance
  // via the same canonical reducer as the tile above, so the trend matches.
  const netWorthSeries = dateSeries.map((_, i) =>
    computeNetWorthFromAccounts(
      list.map((a) => ({ type: a.type, subtype: a.subtype, balanceCents: a.sparkline?.[i] ?? a.current_balance_cents })),
    ).netWorthCents,
  );
  const nwDelta   = (netWorthSeries[netWorthSeries.length - 1] ?? netWorth) - (netWorthSeries[0] ?? netWorth);
  const nwHasTrend = netWorthSeries.length > 1 && Math.min(...netWorthSeries) !== Math.max(...netWorthSeries);
  const nwColor   = nwDelta >= 0 ? brand.pine : brand.danger;

  return (
    <PageShell width="standard" className="space-y-6">
      {/* The primary "Connect a Bank" CTA rides the header action slot like
          Transactions/Analytics; the empty state below keeps its own copy. */}
      <PageHeader eyebrow="Money" title="Your Accounts" action={<ConnectBankHeaderButton />} />

      <div className="space-y-2 sm:space-y-3">
        {/* Featured net-worth card with 30-day trend — the single most
            motivating number on the page, so it gets the room. */}
        <Card bordered className="px-4 py-4 sm:px-5 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs text-gray-500 dark:text-ink-50/65 mb-0.5">Net Worth</p>
            <p className="text-2xl sm:text-3xl font-bold tabular-nums text-brand-green truncate" title={fmtCents(netWorth)}>
              {fmtCentsShort(netWorth)}
            </p>
            {nwHasTrend && (
              <p className={`text-xs mt-0.5 tabular-nums ${nwDelta >= 0 ? "text-brand-green" : "text-rose-600"}`}>
                {fmtDelta(nwDelta)} <span className="text-gray-500 dark:text-ink-50/65 font-normal">in 30 days</span>
              </p>
            )}
          </div>
          {nwHasTrend && (
            <Sparkline
              values={netWorthSeries}
              width={120}
              height={44}
              stroke={nwColor}
              fill={nwColor}
              className="shrink-0 hidden sm:block"
              ariaLabel={`Net worth 30-day trend, ${fmtDelta(nwDelta)}`}
            />
          )}
        </Card>

        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          {[
            { label: "Total Assets", value: totalAssets, color: "text-brand-black dark:text-ink-50" },
            { label: "Total Debt",   value: totalDebt,   color: "text-rose-600"   },
          ].map(({ label, value, color }) => (
            <Card key={label} bordered className="px-3 py-3 sm:px-5 sm:py-4 min-w-0">
              <p className="text-[10px] sm:text-xs text-gray-500 dark:text-ink-50/65 mb-0.5 sm:mb-1">{label}</p>
              <p className={`text-base sm:text-xl font-bold truncate tabular-nums ${color}`} title={fmtCents(value)}>{fmtCentsShort(value)}</p>
            </Card>
          ))}
        </div>
      </div>

      <AccountsManager
        accounts={list}
        plaidItems={plaidItems ?? []}
        currentUserId={user.id}
        memberNames={memberNames}
        homeValueEnabled={hvEnabled}
        isPlus={isPlus}
      />
    </PageShell>
  );
}
