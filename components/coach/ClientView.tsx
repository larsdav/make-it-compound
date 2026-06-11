import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { loadSplitsInRange } from "@/lib/transactions/splits";
import { isAssetAccount, isLiabilityAccount } from "@/schemas/domain/account";
import ClientSnapshotPdfButton from "./ClientSnapshotPdfButton";
import ClientTransactions from "./ClientTransactions";

/**
 * Read-only client view shared by:
 *   â€¢ /coach/clients/[id]            â€” used by coaches with an active connection
 *   â€¢ /admin/clients/[customerId]    â€” used by the platform admin (bypass)
 *
 * Same data, same layout. Caller has already done the access check + access
 * logging; we just render.
 */
export interface ClientViewProps {
  customerId:    string;
  /** "/coach" or "/admin/clients" â€” controls the "back" link. */
  backHref:      string;
  backLabel:     string;
  /** Banner shown when the viewer is admin without an explicit connection. */
  isAdminBypass: boolean;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

// Whole-dollar variant for the headline stat cards. The 5-up grid is too
// narrow for cents at text-2xl, so balances in the thousands overflow the
// card. Tables/goals/budget below keep full precision (they have room).
function fmtWhole(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

interface AccountRow {
  id: string;
  name: string;
  type: string;
  subtype: string;
  current_balance_cents: number;
}
interface TxRow {
  id: string;
  date: string;
  name: string;
  merchant_name: string | null;
  amount_cents: number;
  category_id: string | null;
}
interface SplitDisplay {
  category_id: string | null;
  amount_cents: number;
  note: string | null;
}
interface CategoryRow { id: string; name: string }

interface GoalRow {
  id: string;
  name: string;
  type: string;
  emoji: string | null;
  target_amount_cents: number;
  current_amount_cents: number;
  target_date: string | null;
  starting_balance_cents: number | null;
  account_balance_cents: number | null;
}

function computeGoalProgress(g: GoalRow): {
  currentCents: number;
  pct: number;
  onTrack: boolean | null;
  monthsRemaining: number | null;
  monthlyNeeded: number | null;
} {
  // For account-linked goals the live balance trumps the stored amount.
  // Floor at 0 so a credit-balance / over-drawn linked account can't render
  // negative progress (matches lib/goals.resolveGoalCurrentCents).
  const cur = g.account_balance_cents !== null
    ? Math.max(0, g.account_balance_cents - (g.starting_balance_cents ?? 0))
    : g.current_amount_cents;
  const pct = g.target_amount_cents > 0
    ? Math.min(100, Math.max(0, (cur / g.target_amount_cents) * 100))
    : 0;

  if (!g.target_date) {
    return { currentCents: cur, pct, onTrack: null, monthsRemaining: null, monthlyNeeded: null };
  }
  const today = new Date();
  const target = new Date(g.target_date + "T00:00:00Z");
  const msPerMonth = 30.4375 * 86_400_000;
  const monthsRemaining = Math.max(0, Math.round((target.getTime() - today.getTime()) / msPerMonth));
  const remaining = Math.max(0, g.target_amount_cents - cur);
  const monthlyNeeded = monthsRemaining > 0 ? remaining / monthsRemaining : remaining;

  // "On track" if the proportion of time elapsed is >= the proportion saved.
  const onTrack = pct >= 100 ? true : (monthsRemaining === 0 ? false : null);
  // Light heuristic: if there's >1 month left and pct is reasonable for time elapsed.
  // We don't have the original target date math here; treat as "needs work" only
  // when overdue or near-overdue with low progress.
  const refinedOnTrack = pct >= 100
    ? true
    : monthsRemaining <= 1 && pct < 90
      ? false
      : onTrack;

  return { currentCents: cur, pct, onTrack: refinedOnTrack, monthsRemaining, monthlyNeeded };
}

export default async function ClientView({ customerId, backHref, backLabel, isAdminBypass }: ClientViewProps) {
  const env = await getEnvAsync();
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;

  // Last 6 calendar months (oldest â†’ newest) for the cash-flow trend.
  const trendMonths = Array.from({ length: 6 }, (_, i) => {
    const m = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
    return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`;
  });
  const trendStart = `${trendMonths[0]}-01`;

  // Cashflow exclusion â€” mirrors what analytics + weekly-score use so the
  // savings rate here matches what the client sees in their own app.
  const transferCatIds = await getTransferCategoryIds(customerId, env).catch(() => [] as string[]);
  const cashExcl = transferExclusionClause(transferCatIds);

  const [profile, accountsRes, txRes, budgetsRes, cashflowRes, goalsRes, spendByCatRes, trendRes] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name, created_at FROM profiles WHERE id = ? LIMIT 1")
      .bind(customerId)
      .first<{ full_name: string | null; created_at: string }>(),
    env.DB_CORE
      .prepare(
        // Coach view mirrors what the client sees on their accounts page â€”
        // disconnected banks are hidden so net-worth totals match.
        `SELECT id, name, type, subtype, current_balance_cents
         FROM accounts
         WHERE user_id = ?
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE user_id = ? AND status = 'disconnected'
                ))`,
      )
      .bind(customerId, customerId)
      .all<AccountRow>(),
    ledgerForUser(customerId, env)
      .prepare(
        `SELECT id, date, name, merchant_name, amount_cents, category_id
         FROM transactions
         WHERE user_id = ?
         ORDER BY date DESC, id DESC
         LIMIT 300`,
      )
      .bind(customerId)
      .all<TxRow>(),
    env.DB_CORE
      .prepare("SELECT category_id, amount_cents FROM budgets WHERE user_id = ? AND month = ?")
      .bind(customerId, monthStart)
      .all<{ category_id: string; amount_cents: number }>(),
    ledgerForUser(customerId, env)
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income,
           COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END), 0) AS expense
         FROM transactions
         WHERE user_id = ? AND date >= ?${cashExcl.sql}`,
      )
      .bind(customerId, monthStart, ...cashExcl.binds)
      .first<{ income: number; expense: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT g.id, g.name, g.type, g.emoji, g.target_amount_cents, g.current_amount_cents,
                g.target_date, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE g.user_id = ? AND g.status = 'active' AND g.archived_at IS NULL
         ORDER BY g.created_at DESC`,
      )
      .bind(customerId)
      .all<GoalRow>(),
    // Per-category spend this month (expense rows only, transfers excluded) so
    // the coach can coach the line items, not just a single total.
    ledgerForUser(customerId, env)
      .prepare(
        `SELECT category_id, COALESCE(SUM(amount_cents),0) AS spent
         FROM transactions
         WHERE user_id = ? AND date >= ? AND amount_cents > 0${cashExcl.sql}
         GROUP BY category_id`,
      )
      .bind(customerId, monthStart, ...cashExcl.binds)
      .all<{ category_id: string | null; spent: number }>(),
    // 6-month income vs expense trend.
    ledgerForUser(customerId, env)
      .prepare(
        `SELECT substr(date,1,7) AS month,
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END),0) AS income,
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END),0) AS expense
         FROM transactions
         WHERE user_id = ? AND date >= ?${cashExcl.sql}
         GROUP BY month`,
      )
      .bind(customerId, trendStart, ...cashExcl.binds)
      .all<{ month: string; income: number; expense: number }>(),
  ]);

  const accounts = accountsRes.results ?? [];
  const recentTx = txRes.results ?? [];
  const budgetTotals = budgetsRes.results ?? [];
  const spendByCat = spendByCatRes.results ?? [];
  const goals = goalsRes.results ?? [];
  const goalsWithProgress = goals.map((g) => ({ ...g, ...computeGoalProgress(g) }));

  const incomeCents  = cashflowRes?.income  ?? 0;
  const expenseCents = cashflowRes?.expense ?? 0;
  const savingsRatePct = incomeCents > 0
    ? Math.round(Math.max(0, (incomeCents - expenseCents) / incomeCents) * 100)
    : null;

  // â”€â”€ Splits â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Split parents have a NULL category_id, so without folding splits back in
  // the coach's per-category spend (spendByCat) drops split money into a bare
  // "Uncategorized" bucket and the recent-tx list shows split rows with no
  // category. Load the month's splits for both fixes.
  const monthSplits = await loadSplitsInRange(env, [customerId], monthStart, `${monthStart.slice(0, 7)}-31`)
    .catch(() => []);
  // Per-parent breakdown for the recent-tx list (notes + own-month-agnostic).
  // The recent-tx list spans up to 300 rows / many months, so query its splits
  // directly by parent id rather than reusing the month-bounded helper.
  const splitsByParent = new Map<string, SplitDisplay[]>();
  const recentTxIds = recentTx.map((t) => t.id);
  // D1 caps bound parameters at 100 per query â€” chunks must stay under that
  // (a 500-id chunk threw D1_ERROR "too many SQL variables" on any client
  // with 100+ recent transactions, 2026-06-10).
  const D1_CHUNK = 90;
  if (recentTxIds.length > 0) {
    for (let i = 0; i < recentTxIds.length; i += D1_CHUNK) {
      const chunk = recentTxIds.slice(i, i + D1_CHUNK);
      const ph = chunk.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT transaction_id, category_id, amount_cents, note
           FROM transaction_splits
           WHERE user_id = ? AND transaction_id IN (${ph})
           ORDER BY rowid ASC`,
        )
        .bind(customerId, ...chunk)
        .all<{ transaction_id: string; category_id: string | null; amount_cents: number; note: string | null }>();
      for (const s of results ?? []) {
        const arr = splitsByParent.get(s.transaction_id) ?? [];
        arr.push({ category_id: s.category_id, amount_cents: s.amount_cents, note: s.note });
        splitsByParent.set(s.transaction_id, arr);
      }
    }
  }

  // Cross-DB enrichment: pull category names in one round-trip from
  // compound-core. Gather ids from transactions, budgets, month spend, AND
  // splits so every surface that shows a category name resolves it.
  const splitCatIds = [
    ...monthSplits.map((s) => s.category_id),
    ...Array.from(splitsByParent.values()).flat().map((s) => s.category_id),
  ];
  const categoryIds = Array.from(
    new Set(
      [
        ...recentTx.map((t) => t.category_id),
        ...budgetTotals.map((b) => b.category_id),
        ...spendByCat.map((s) => s.category_id),
        ...splitCatIds,
      ].filter((id): id is string => !!id),
    ),
  );
  const catMap = new Map<string, string>();
  for (let i = 0; i < categoryIds.length; i += D1_CHUNK) {
    const chunk = categoryIds.slice(i, i + D1_CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    const catRes = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<CategoryRow>();
    for (const c of catRes.results ?? []) catMap.set(c.id, c.name);
  }

  // Per-category budget vs. actual for the current month. Merge budgeted
  // (from compound-core) with spent (from compound-ledger), keyed by
  // category. Categories with a budget OR spend show up; sorted by spend.
  const spentByCatId = new Map<string, number>();
  for (const s of spendByCat) {
    if (s.category_id) spentByCatId.set(s.category_id, s.spent);
  }
  // Fold split outflows into the per-category spend. Splits share the txn sign
  // convention (positive = outflow); skip income legs and transfer categories
  // so this matches the cashExcl-filtered aggregate above.
  const transferCatSet = new Set(transferCatIds);
  for (const s of monthSplits) {
    if (s.amount_cents <= 0) continue;
    if (s.category_id && transferCatSet.has(s.category_id)) continue;
    const key = s.category_id ?? "";
    if (!key) continue; // uncategorized split legs aren't actionable line items
    spentByCatId.set(key, (spentByCatId.get(key) ?? 0) + s.amount_cents);
  }
  const budgetByCatId = new Map<string, number>();
  for (const b of budgetTotals) budgetByCatId.set(b.category_id, b.amount_cents);
  const budgetVsActual = Array.from(new Set([...budgetByCatId.keys(), ...spentByCatId.keys()]))
    .map((id) => ({
      id,
      name: catMap.get(id) ?? "Uncategorized",
      budgetedCents: budgetByCatId.get(id) ?? 0,
      spentCents: spentByCatId.get(id) ?? 0,
    }))
    // Only show rows the coach can act on â€” either budgeted or actually spent.
    .filter((r) => r.budgetedCents > 0 || r.spentCents > 0)
    .sort((a, b) => b.spentCents - a.spentCents)
    .slice(0, 10);

  // Cash-flow trend â€” map grouped results onto the fixed 6-month window so
  // months with no activity still render a zero bar.
  const trendByMonth = new Map<string, { income: number; expense: number }>();
  for (const r of trendRes.results ?? []) trendByMonth.set(r.month, { income: r.income, expense: r.expense });
  const trend = trendMonths.map((m) => ({
    month: m,
    income: trendByMonth.get(m)?.income ?? 0,
    expense: trendByMonth.get(m)?.expense ?? 0,
  }));
  const trendMax = Math.max(1, ...trend.map((t) => Math.max(t.income, t.expense)));
  const hasTrend = trend.some((t) => t.income > 0 || t.expense > 0);

  const totalAssets = accounts
    .filter((a) => isAssetAccount(a.type, a.subtype))
    .reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt = accounts
    .filter((a) => isLiabilityAccount(a.type))
    .reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const totalBudgeted = budgetTotals.reduce((s, b) => s + b.amount_cents, 0);

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10">
      <Link href={backHref} className="text-sm text-brand-green dark:text-emerald-400 hover:underline">â† {backLabel}</Link>

      {isAdminBypass && (
        <div className="mt-4 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 text-xs text-amber-800 inline-block">
          Admin access â€” viewing without a coach connection. This is logged with an ADMIN_ prefix in the client&apos;s transparency log.
        </div>
      )}

      <header className="mt-6 mb-10 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-2">Read-only client view</p>
          <h1 className="text-3xl font-bold text-brand-black dark:text-paper">
            {profile?.full_name ?? "(no name set)"}
          </h1>
          <p className="text-sm text-gray-500 dark:text-paper/70 mt-1">
            Client since {profile?.created_at ? new Date(profile.created_at).toLocaleDateString("en-US", { timeZone: "UTC" }) : "â€”"}
          </p>
        </div>
        <ClientSnapshotPdfButton
          clientName={profile?.full_name ?? "Client"}
          totalAssets={totalAssets}
          totalDebt={totalDebt}
          totalBudgeted={totalBudgeted}
          accounts={accounts.map((a) => ({ name: a.name, subtype: a.subtype, balanceCents: a.current_balance_cents }))}
          goals={goalsWithProgress.map((g) => ({
            name: g.name,
            emoji: g.emoji,
            currentCents: g.currentCents,
            targetCents: g.target_amount_cents,
            pct: g.pct,
            targetDate: g.target_date,
            monthlyNeeded: g.monthlyNeeded,
            onTrack: g.onTrack,
          }))}
          spendingTrend={hasTrend ? trend : []}
        />
      </header>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 mb-10">
        <div className="bg-white dark:bg-dark-700 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-gray-500 dark:text-paper/70 uppercase tracking-wider mb-2">Assets</p>
          <p className="text-2xl font-bold text-brand-black dark:text-paper tabular-nums">{fmtWhole(totalAssets)}</p>
        </div>
        <div className="bg-white dark:bg-dark-700 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-gray-500 dark:text-paper/70 uppercase tracking-wider mb-2">Debt</p>
          <p className="text-2xl font-bold text-brand-black dark:text-paper tabular-nums">{fmtWhole(totalDebt)}</p>
        </div>
        <div className="bg-white dark:bg-dark-700 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-gray-500 dark:text-paper/70 uppercase tracking-wider mb-2">
            Income Â· {now.toLocaleDateString("en-US", { month: "short" })}
          </p>
          <p className="text-2xl font-bold text-brand-black dark:text-paper tabular-nums">{fmtWhole(incomeCents)}</p>
        </div>
        <div className="bg-white dark:bg-dark-700 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-gray-500 dark:text-paper/70 uppercase tracking-wider mb-2">
            Spent Â· {now.toLocaleDateString("en-US", { month: "short" })}
          </p>
          <p className={`text-2xl font-bold tabular-nums ${expenseCents > incomeCents && incomeCents > 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-black dark:text-paper"}`}>
            {fmtWhole(expenseCents)}
          </p>
          {incomeCents > 0 && (
            <p className="text-xs text-gray-500 dark:text-paper/70 mt-1 tabular-nums">
              {fmtWhole(incomeCents - expenseCents)} {incomeCents >= expenseCents ? "left" : "over"}
            </p>
          )}
        </div>
        <div className="bg-white dark:bg-dark-700 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-gray-500 dark:text-paper/70 uppercase tracking-wider mb-2">Savings Rate</p>
          <p className={`text-2xl font-bold tabular-nums ${
            savingsRatePct === null ? "text-gray-500 dark:text-paper/70" :
            savingsRatePct >= 20   ? "text-emerald-700 dark:text-emerald-400" :
            savingsRatePct >= 10   ? "text-amber-700 dark:text-amber-400"   : "text-rose-600 dark:text-rose-400"
          }`}>
            {savingsRatePct === null ? "â€”" : `${savingsRatePct}%`}
          </p>
          <p className="text-xs text-gray-500 dark:text-paper/70 mt-1">This Month</p>
        </div>
      </div>

      {/* â”€â”€ Cash-flow trend (6 months) â”€â”€ */}
      <section className="mb-10" aria-label="Six-month cash flow">
        <h2 className="text-sm font-bold text-brand-black dark:text-paper mb-3">Cash Flow â€” Last 6 Months</h2>
        <div className="bg-white dark:bg-dark-700 rounded-2xl p-6 shadow-sm">
          {!hasTrend ? (
            <p className="text-sm text-gray-500 dark:text-paper/70 text-center py-4">Not enough history yet â€” check back once a few weeks of transactions have synced.</p>
          ) : (
            <>
              <div className="flex items-end gap-3" role="img" aria-label="Monthly income versus spending for the last six months">
                {trend.map((t) => {
                  const incH = Math.round((t.income / trendMax) * 100);
                  const expH = Math.round((t.expense / trendMax) * 100);
                  return (
                    <div key={t.month} className="flex-1 flex flex-col items-center gap-1.5 min-w-0">
                      <div className="flex items-end gap-1 h-28 w-full justify-center">
                        <div className="w-1/3 bg-emerald-500 rounded-t" style={{ height: `${Math.max(2, incH)}%` }} title={`Income ${fmt(t.income)}`} />
                        <div className="w-1/3 bg-rose-400 rounded-t" style={{ height: `${Math.max(2, expH)}%` }} title={`Spent ${fmt(t.expense)}`} />
                      </div>
                      <span className="text-[10px] text-gray-500 dark:text-paper/70">
                        {new Date(t.month + "-02").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-4 mt-4 text-xs text-gray-500 dark:text-paper/70">
                <span className="flex items-center"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-500 mr-1.5" aria-hidden="true" />Income</span>
                <span className="flex items-center"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-rose-400 mr-1.5" aria-hidden="true" />Spent</span>
              </div>
            </>
          )}
        </div>
      </section>

      {/* â”€â”€ Budget vs. actual (per category, current month) â”€â”€ */}
      <section className="mb-10" aria-label="Budget versus actual">
        <h2 className="text-sm font-bold text-brand-black dark:text-paper mb-3">
          Budget vs. Actual â€” {now.toLocaleDateString("en-US", { month: "long" })}
        </h2>
        <div className="bg-white dark:bg-dark-700 rounded-2xl p-6 shadow-sm">
          {budgetVsActual.length === 0 ? (
            <p className="px-2 py-6 text-sm text-gray-500 dark:text-paper/70 text-center">
              No budget or spending recorded this month yet.
            </p>
          ) : (
            <ul className="space-y-3">
              {budgetVsActual.map((r) => {
                const hasBudget = r.budgetedCents > 0;
                const over = hasBudget && r.spentCents > r.budgetedCents;
                const pct = hasBudget ? Math.min(100, Math.round((r.spentCents / r.budgetedCents) * 100)) : 0;
                return (
                  <li key={r.id}>
                    <div className="flex items-baseline justify-between text-sm mb-1.5 gap-3">
                      <span className="font-medium text-brand-black dark:text-paper truncate">{r.name}</span>
                      <span className={`tabular-nums shrink-0 ${over ? "text-rose-600 dark:text-rose-400 font-semibold" : "text-gray-500 dark:text-paper/70"}`}>
                        {fmt(r.spentCents)}
                        {hasBudget ? <> / {fmt(r.budgetedCents)}</> : <span className="text-gray-500 dark:text-paper/70"> Â· No Budget</span>}
                        {over && <span className="ml-2 text-xs">Over</span>}
                      </span>
                    </div>
                    <div className="h-2 bg-stone-100 dark:bg-dark-600 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${over ? "bg-rose-500" : hasBudget ? "bg-brand-green" : "bg-stone-300 dark:bg-dark-400"}`}
                        style={{ width: hasBudget ? `${pct}%` : "100%" }}
                        aria-hidden="true"
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* â”€â”€ Goals â€” visible to coach so on-track conversations are data-driven. â”€â”€ */}
      <section className="mb-10" aria-label="Client savings goals">
        <h2 className="text-sm font-bold text-brand-black dark:text-paper mb-3">Goals</h2>
        <div className="bg-white dark:bg-dark-700 rounded-2xl overflow-hidden shadow-sm">
          {goalsWithProgress.length === 0 ? (
            <p className="px-6 py-8 text-sm text-gray-500 dark:text-paper/70 text-center">
              No active goals.{" "}
              <span className="text-xs text-gray-500 dark:text-paper/70">
                A great first session question: &quot;What are you saving for?&quot;
              </span>
            </p>
          ) : (
            <ul className="divide-y divide-stone-100 dark:divide-dark-300">
              {goalsWithProgress.map((g) => {
                const toneClass =
                  g.onTrack === true  ? "bg-emerald-500"
                  : g.onTrack === false ? "bg-rose-500"
                  : "bg-brand-green";
                const statusBadge =
                  g.pct >= 100        ? { label: "Achieved",    cls: "bg-emerald-100 text-emerald-700" }
                  : g.onTrack === false ? { label: "Off Track", cls: "bg-rose-100 text-rose-700" }
                  : g.onTrack === true  ? { label: "On Track",  cls: "bg-emerald-100 text-emerald-700" }
                  : { label: "Active", cls: "bg-stone-100 text-gray-600 dark:bg-dark-600 dark:text-paper/80" };
                return (
                  <li key={g.id} className="px-5 py-4">
                    <div className="flex items-baseline justify-between gap-3 mb-2">
                      <p className="text-sm font-semibold text-brand-black dark:text-paper truncate">
                        {g.emoji && <span aria-hidden="true" className="mr-1.5">{g.emoji}</span>}
                        {g.name}
                      </p>
                      <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${statusBadge.cls}`}>
                        {statusBadge.label}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between text-xs text-gray-500 dark:text-paper/70 mb-1.5">
                      <span className="tabular-nums">
                        {fmt(g.currentCents)} / {fmt(g.target_amount_cents)}
                      </span>
                      <span className="tabular-nums">{Math.round(g.pct)}%</span>
                    </div>
                    <div
                      className="h-2 bg-stone-100 dark:bg-dark-600 rounded-full overflow-hidden"
                      role="progressbar"
                      aria-valuenow={Math.round(g.pct)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${g.name}: ${Math.round(g.pct)} percent complete`}
                    >
                      <div className={`h-full ${toneClass} transition-all`} style={{ width: `${g.pct}%` }} />
                    </div>
                    {g.target_date && g.monthsRemaining !== null && g.pct < 100 && (
                      <p className="text-xs text-gray-500 dark:text-paper/70 mt-2">
                        {g.monthsRemaining === 0
                          ? `Target date ${new Date(g.target_date + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })} â€” Overdue`
                          : `${g.monthsRemaining} month${g.monthsRemaining === 1 ? "" : "s"} left`}
                        {g.monthlyNeeded !== null && g.pct < 100 && (
                          <span className="ml-2">
                            Â· Needs {fmt(g.monthlyNeeded)}/mo to finish
                          </span>
                        )}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-paper mb-3">Accounts</h2>
        <div className="bg-white dark:bg-dark-700 rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
          {accounts.length === 0 ? (
            <p className="px-6 py-8 text-sm text-gray-500 dark:text-paper/70 text-center">No accounts connected yet.</p>
          ) : (
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-stone-50 dark:bg-dark-600 text-xs text-gray-500 dark:text-paper/70 uppercase tracking-wider">
                <tr><th className="text-left px-6 py-3">Name</th><th className="text-left px-6 py-3">Type</th><th className="text-right px-6 py-3">Balance</th></tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-t border-stone-100 dark:border-dark-300">
                    <td className="px-6 py-3 text-brand-black dark:text-paper">{a.name}</td>
                    <td className="px-6 py-3 text-gray-500 dark:text-paper/70 capitalize">{a.subtype}</td>
                    <td className="px-6 py-3 text-right font-medium">{fmt(a.current_balance_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <ClientTransactions
        transactions={recentTx.map((t) => ({
          ...t,
          category_name: t.category_id ? (catMap.get(t.category_id) ?? null) : null,
          splits: (splitsByParent.get(t.id) ?? []).map((s) => ({
            category_id: s.category_id,
            category_name: s.category_id ? (catMap.get(s.category_id) ?? null) : null,
            amount_cents: s.amount_cents,
          })),
        }))}
        categories={Array.from(catMap.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))}
      />
    </div>
  );
}
