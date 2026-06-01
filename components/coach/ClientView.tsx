import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import ClientSnapshotPdfButton from "./ClientSnapshotPdfButton";

/**
 * Read-only client view shared by:
 *   • /coach/clients/[id]            — used by coaches with an active connection
 *   • /admin/clients/[customerId]    — used by the platform admin (bypass)
 *
 * Same data, same layout. Caller has already done the access check + access
 * logging; we just render.
 */
export interface ClientViewProps {
  customerId:    string;
  /** "/coach" or "/admin/clients" — controls the "back" link. */
  backHref:      string;
  backLabel:     string;
  /** Banner shown when the viewer is admin without an explicit connection. */
  isAdminBypass: boolean;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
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

  const [profile, accountsRes, txRes, budgetsRes, goalsRes] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name, created_at FROM profiles WHERE id = ? LIMIT 1")
      .bind(customerId)
      .first<{ full_name: string | null; created_at: string }>(),
    env.DB_CORE
      .prepare(
        // Coach view mirrors what the client sees on their accounts page —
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
    env.DB_LEDGER
      .prepare(
        `SELECT id, date, name, merchant_name, amount_cents, category_id
         FROM transactions
         WHERE user_id = ?
         ORDER BY date DESC, id DESC
         LIMIT 20`,
      )
      .bind(customerId)
      .all<TxRow>(),
    env.DB_CORE
      .prepare("SELECT amount_cents FROM budgets WHERE user_id = ? AND month = ?")
      .bind(customerId, monthStart)
      .all<{ amount_cents: number }>(),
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
  ]);

  const accounts = accountsRes.results ?? [];
  const recentTx = txRes.results ?? [];
  const budgetTotals = budgetsRes.results ?? [];
  const goals = goalsRes.results ?? [];
  const goalsWithProgress = goals.map((g) => ({ ...g, ...computeGoalProgress(g) }));

  // Cross-DB enrichment: pull category names in one round-trip from compound-core.
  const categoryIds = Array.from(
    new Set(recentTx.map((t) => t.category_id).filter((id): id is string => !!id)),
  );
  const catMap = new Map<string, string>();
  if (categoryIds.length > 0) {
    const placeholders = categoryIds.map(() => "?").join(",");
    const catRes = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${placeholders})`)
      .bind(...categoryIds)
      .all<CategoryRow>();
    for (const c of catRes.results ?? []) catMap.set(c.id, c.name);
  }

  const totalAssets = accounts
    .filter((a) => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt = accounts
    .filter((a) => a.type === "credit" || a.type === "loan")
    .reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const totalBudgeted = budgetTotals.reduce((s, b) => s + b.amount_cents, 0);

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10">
      <Link href={backHref} className="text-sm text-brand-green hover:underline">← {backLabel}</Link>

      {isAdminBypass && (
        <div className="mt-4 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 text-xs text-amber-800 inline-block">
          Admin access — viewing without a coach connection. This is logged with an ADMIN_ prefix in the client&apos;s transparency log.
        </div>
      )}

      <header className="mt-6 mb-10 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Read-only client view</p>
          <h1 className="text-3xl font-bold text-brand-black dark:text-white">
            {profile?.full_name ?? "(no name set)"}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Client since {profile?.created_at ? new Date(profile.created_at).toLocaleDateString("en-US", { timeZone: "UTC" }) : "—"}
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
        />
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-10">
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Assets</p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalAssets)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Debt</p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalDebt)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
            Budget · {now.toLocaleDateString("en-US", { month: "long" })}
          </p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalBudgeted)}</p>
        </div>
      </div>

      {/* ── Goals — visible to coach so on-track conversations are data-driven. ── */}
      <section className="mb-10" aria-label="Client savings goals">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Goals</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
          {goalsWithProgress.length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">
              No active goals.{" "}
              <span className="text-xs text-slate-400">
                A great first session question: &quot;What are you saving for?&quot;
              </span>
            </p>
          ) : (
            <ul className="divide-y divide-stone-100 dark:divide-gray-800">
              {goalsWithProgress.map((g) => {
                const toneClass =
                  g.onTrack === true  ? "bg-emerald-500"
                  : g.onTrack === false ? "bg-rose-500"
                  : "bg-brand-green";
                const statusBadge =
                  g.pct >= 100        ? { label: "achieved",    cls: "bg-emerald-100 text-emerald-700" }
                  : g.onTrack === false ? { label: "off track", cls: "bg-rose-100 text-rose-700" }
                  : g.onTrack === true  ? { label: "on track",  cls: "bg-emerald-100 text-emerald-700" }
                  : { label: "active", cls: "bg-stone-100 text-slate-500" };
                return (
                  <li key={g.id} className="px-5 py-4">
                    <div className="flex items-baseline justify-between gap-3 mb-2">
                      <p className="text-sm font-semibold text-brand-black dark:text-white truncate">
                        {g.emoji && <span aria-hidden="true" className="mr-1.5">{g.emoji}</span>}
                        {g.name}
                      </p>
                      <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${statusBadge.cls}`}>
                        {statusBadge.label}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between text-xs text-slate-500 mb-1.5">
                      <span className="tabular-nums">
                        {fmt(g.currentCents)} / {fmt(g.target_amount_cents)}
                      </span>
                      <span className="tabular-nums">{Math.round(g.pct)}%</span>
                    </div>
                    <div
                      className="h-2 bg-stone-100 dark:bg-gray-800 rounded-full overflow-hidden"
                      role="progressbar"
                      aria-valuenow={Math.round(g.pct)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${g.name}: ${Math.round(g.pct)} percent complete`}
                    >
                      <div className={`h-full ${toneClass} transition-all`} style={{ width: `${g.pct}%` }} />
                    </div>
                    {g.target_date && g.monthsRemaining !== null && g.pct < 100 && (
                      <p className="text-xs text-slate-400 mt-2">
                        {g.monthsRemaining === 0
                          ? `Target date ${new Date(g.target_date + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })} — overdue`
                          : `${g.monthsRemaining} month${g.monthsRemaining === 1 ? "" : "s"} left`}
                        {g.monthlyNeeded !== null && g.pct < 100 && (
                          <span className="ml-2">
                            · needs {fmt(g.monthlyNeeded)}/mo to finish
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
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Accounts</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
          {accounts.length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">No accounts connected yet.</p>
          ) : (
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs text-slate-500 uppercase tracking-wider">
                <tr><th className="text-left px-6 py-3">Name</th><th className="text-left px-6 py-3">Type</th><th className="text-right px-6 py-3">Balance</th></tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-t border-stone-100 dark:border-gray-800">
                    <td className="px-6 py-3 text-brand-black dark:text-white">{a.name}</td>
                    <td className="px-6 py-3 text-slate-500">{a.subtype}</td>
                    <td className="px-6 py-3 text-right font-medium">{fmt(a.current_balance_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Recent transactions</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
          {recentTx.length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">No transactions yet.</p>
          ) : (
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs text-slate-500 uppercase tracking-wider">
                <tr><th className="text-left px-6 py-3">Date</th><th className="text-left px-6 py-3">Merchant</th><th className="text-left px-6 py-3">Category</th><th className="text-right px-6 py-3">Amount</th></tr>
              </thead>
              <tbody>
                {recentTx.map((t) => {
                  const catName = t.category_id ? catMap.get(t.category_id) ?? null : null;
                  return (
                    <tr key={t.id} className="border-t border-stone-100 dark:border-gray-800">
                      <td className="px-6 py-3 text-slate-500">{t.date}</td>
                      <td className="px-6 py-3 text-brand-black dark:text-white">{t.merchant_name ?? t.name}</td>
                      <td className="px-6 py-3 text-slate-500">{catName ?? "—"}</td>
                      <td className="px-6 py-3 text-right font-medium">{fmt(t.amount_cents)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
