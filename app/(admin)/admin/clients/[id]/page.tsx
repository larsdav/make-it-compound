import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { decryptNote, decryptAccountMask } from "@/lib/encryption";
import CoachingNotesEditor from "./CoachingNotesEditor";
import ClientEditPanel from "./ClientEditPanel";

export const metadata: Metadata = {
  title: "Client detail",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function formatDate(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatTxDate(iso: string) {
  const d = new Date(iso + "T00:00:00");
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

const statusStyles = {
  invited: "bg-amber-50 text-amber-700 border-amber-200",
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  paused: "bg-stone-100 text-slate-500 border-stone-200",
};

const GROUPS: { label: string; names: string[] }[] = [
  { label: "Housing",        names: ["Rent / Mortgage", "Utilities", "Internet / Phone"] },
  { label: "Food & Drink",   names: ["Groceries", "Restaurants", "Coffee"] },
  { label: "Transportation", names: ["Gas", "Car Payment", "Rideshare"] },
  { label: "Health",         names: ["Health Insurance", "Pharmacy"] },
  { label: "Shopping",       names: ["Shopping", "Amazon"] },
  { label: "Entertainment",  names: ["Streaming", "Entertainment"] },
  { label: "Personal",       names: ["Gym", "Personal Care"] },
  { label: "Savings",        names: ["Savings Transfer"] },
  { label: "Other",          names: [] },
];

export default async function ClientDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();

  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd   = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0];
  const displayMonth = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const [
    { data: client },
    { data: accounts },
    { data: transactions },
    { data: budgets },
    { data: spendRows },
    { data: goals },
    { data: debts },
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, status, household_size, monthly_income_cents, last_active_at, created_at, coaching_notes")
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("accounts")
      .select("id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual")
      .eq("user_id", id)
      .order("institution_name")
      .order("name"),
    supabase
      .from("transactions")
      .select("id, date, name, merchant_name, amount_cents, category_id, categories(name, icon, color)")
      .eq("user_id", id)
      .order("date", { ascending: false })
      .limit(25),
    supabase
      .from("budgets")
      .select("id, amount_cents, category_id, categories(id, name, icon, color, is_income)")
      .eq("user_id", id)
      .eq("month", monthStart),
    supabase
      .from("transactions")
      .select("category_id, amount_cents")
      .eq("user_id", id)
      .gte("date", monthStart)
      .lte("date", monthEnd)
      .gt("amount_cents", 0),
    supabase
      .from("goals")
      .select("id, name, type, target_amount_cents, current_amount_cents, target_date, status, accounts(name)")
      .eq("user_id", id)
      .eq("status", "active")
      .order("created_at"),
    supabase
      .from("debts")
      .select("id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents, payoff_strategy")
      .eq("user_id", id)
      .order("apr_basis_points", { ascending: false }),
  ]);

  if (!client) notFound();

  // ── Audit log ─────────────────────────────────────────────────
  const { data: { user: adminUser } } = await supabase.auth.getUser();
  if (adminUser) {
    await supabase.from("audit_log").insert({
      user_id: adminUser.id,
      action: "admin_view_client",
      target_user_id: id,
      metadata: { page: "client_detail" },
    }).then(() => {});
  }

  // ── Accounts summary ──────────────────────────────────────────
  const accountList = (accounts ?? []).map(a => ({
    ...a,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));
  const totalAssets = accountList.filter(a => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt   = accountList.filter(a => a.type === "credit" || a.type === "loan")
    .reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth    = totalAssets - totalDebt;

  const byInstitution: Record<string, typeof accountList> = {};
  for (const a of accountList) {
    const key = a.institution_name ?? "Other";
    if (!byInstitution[key]) byInstitution[key] = [];
    byInstitution[key].push(a);
  }

  // ── Budget summary ────────────────────────────────────────────
  type BudgetRow = {
    id: string; amount_cents: number; category_id: string;
    categories: { id: string; name: string; icon: string; color: string; is_income: boolean } | null;
  };
  const expenseBudgets = ((budgets ?? []) as unknown as BudgetRow[]).filter(b => !b.categories?.is_income);

  const spendByCat: Record<string, number> = {};
  for (const row of spendRows ?? []) {
    if (row.category_id) spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
  }

  const totalBudgeted = expenseBudgets.reduce((s, b) => s + b.amount_cents, 0);
  const totalSpent    = expenseBudgets.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);
  const remaining     = totalBudgeted - totalSpent;

  const byName: Record<string, BudgetRow> = {};
  for (const b of expenseBudgets) { if (b.categories?.name) byName[b.categories.name] = b; }
  const assigned = new Set(GROUPS.flatMap(g => g.names));
  const finalGroups = GROUPS.map(g => ({
    label: g.label,
    rows: g.names.map(n => byName[n]).filter(Boolean) as BudgetRow[],
  }));
  finalGroups.find(g => g.label === "Other")!.rows.push(
    ...expenseBudgets.filter(b => b.categories && !assigned.has(b.categories.name))
  );

  // ── Transactions grouped by date ──────────────────────────────
  const txByDate: Record<string, typeof transactions> = {};
  for (const t of transactions ?? []) {
    if (!txByDate[t.date]) txByDate[t.date] = [];
    txByDate[t.date]!.push(t);
  }
  const txDates = Object.keys(txByDate).sort((a, b) => b.localeCompare(a));

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-8 space-y-8">
      <div className="flex items-center justify-between">
        <Link href="/admin" className="text-brand-green text-sm font-medium hover:text-brand-gold inline-flex items-center gap-1 transition-colors">
          ← All clients
        </Link>
        <ClientEditPanel
          clientId={id}
          initialData={{
            full_name: client.full_name,
            status: client.status as "active" | "invited" | "paused",
            household_size: client.household_size,
            monthly_income_cents: client.monthly_income_cents,
          }}
        />
      </div>

      {/* ── Profile header ── */}
      <div className="bg-brand-green rounded-2xl p-6 text-white">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center text-sm font-bold">
                {(client.full_name ?? "?").slice(0, 2).toUpperCase()}
              </div>
              <h1 className="text-2xl font-bold">{client.full_name ?? "Unnamed client"}</h1>
              <span className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${statusStyles[client.status as keyof typeof statusStyles]}`}>
                {client.status}
              </span>
            </div>
            <p className="text-sm text-white/70 ml-13">
              Joined {formatDate(client.created_at)}
              {client.last_active_at && ` · Last active ${formatDate(client.last_active_at)}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            {client.household_size && (
              <div>
                <p className="text-white/60 text-xs uppercase tracking-widest mb-0.5">Household</p>
                <p className="font-semibold">{client.household_size} {client.household_size === 1 ? "person" : "people"}</p>
              </div>
            )}
            {client.monthly_income_cents && (
              <div>
                <p className="text-white/60 text-xs uppercase tracking-widest mb-0.5">Monthly income</p>
                <p className="font-semibold">{fmt(client.monthly_income_cents)}</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Net worth strip ── */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Net Worth",    value: netWorth,    color: netWorth >= 0 ? "text-brand-green" : "text-rose-600" },
          { label: "Total Assets", value: totalAssets, color: "text-brand-black dark:text-white" },
          { label: "Total Debt",   value: totalDebt,   color: "text-rose-600" },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-3 py-3 sm:px-5 sm:py-4">
            <p className="text-[10px] sm:text-xs text-slate-500 mb-0.5 sm:mb-1">{label}</p>
            <p className={`text-base sm:text-xl font-bold truncate ${color}`}>{fmt(value)}</p>
          </div>
        ))}
      </div>

      {/* ── Accounts ── */}
      <section>
        <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-3">Accounts</h2>
        {accountList.length === 0 ? (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-8 text-center text-sm text-slate-400 dark:text-slate-500">No accounts linked yet.</div>
        ) : (
          <div className="space-y-3">
            {Object.entries(byInstitution).map(([institution, accts]) => (
              <div key={institution} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
                <div className="px-6 py-3.5 bg-stone-50 dark:bg-gray-800 border-b border-stone-100 dark:border-gray-700">
                  <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">{institution}</p>
                </div>
                <div className="divide-y divide-stone-50 dark:divide-gray-800">
                  {accts.map(a => (
                    <div key={a.id} className="px-6 py-4 flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-brand-black dark:text-white">
                          {a.name}{a.mask ? ` ···${a.mask}` : ""}
                        </p>
                        <p className="text-xs text-slate-400 capitalize">{a.subtype ?? a.type}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-semibold text-brand-black dark:text-white">{fmt(a.current_balance_cents)}</p>
                        {a.available_balance_cents != null && a.available_balance_cents !== a.current_balance_cents && (
                          <p className="text-xs text-slate-400">{fmt(a.available_balance_cents)} avail.</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── Budget (current month) ── */}
      <section>
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest">Budget · {displayMonth}</h2>
          {totalBudgeted > 0 && (
            <span className={`text-xs font-semibold ${remaining < 0 ? "text-rose-600" : "text-slate-500"}`}>
              {remaining < 0 ? `${fmt(Math.abs(remaining))} over` : `${fmt(remaining)} remaining`}
            </span>
          )}
        </div>

        {expenseBudgets.length === 0 ? (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-8 text-center text-sm text-slate-400 dark:text-slate-500">No budget set for this month.</div>
        ) : (
          <>
            {/* Overall bar */}
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-4 mb-3">
              <div className="flex justify-between text-xs text-slate-500 mb-2">
                <span>{fmt(totalSpent)} of {fmt(totalBudgeted)} spent</span>
              </div>
              <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-2.5">
                <div
                  className={`h-2.5 rounded-full ${totalSpent > totalBudgeted ? "bg-rose-500" : "bg-brand-green"}`}
                  style={{ width: `${totalBudgeted > 0 ? Math.min((totalSpent / totalBudgeted) * 100, 100) : 0}%` }}
                />
              </div>
            </div>

            <div className="space-y-1">
              {finalGroups.filter(g => g.rows.length > 0).map(group => {
                const groupBudgeted = group.rows.reduce((s, b) => s + b.amount_cents, 0);
                const groupSpent    = group.rows.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);
                return (
                  <div key={group.label} className="bg-white rounded-2xl shadow-sm overflow-hidden mb-3">
                    <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-gray-800 border-b border-stone-100 dark:border-gray-700">
                      <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">{group.label}</p>
                      <div className="flex items-center gap-3 text-xs text-slate-500">
                        <span className="font-semibold text-brand-black dark:text-white">{fmt(groupSpent)}</span>
                        <span>of {fmt(groupBudgeted)}</span>
                      </div>
                    </div>
                    <div className="divide-y divide-stone-50 dark:divide-gray-800">
                      {group.rows.map(b => {
                        const cat  = b.categories!;
                        const spent = spendByCat[b.category_id] ?? 0;
                        const left  = b.amount_cents - spent;
                        const over  = spent > b.amount_cents;
                        const pct   = b.amount_cents > 0 ? Math.min((spent / b.amount_cents) * 100, 100) : 0;
                        return (
                          <div key={b.id} className="px-6 py-4">
                            <div className="flex items-center justify-between mb-2">
                              <div className="flex items-center gap-2.5">
                                <span className="text-lg w-6 text-center">{cat.icon}</span>
                                <span className="text-sm font-medium text-brand-black dark:text-white">{cat.name}</span>
                              </div>
                              <div className="flex items-center gap-2 text-sm">
                                <span className={`font-semibold ${over ? "text-rose-600" : "text-brand-black dark:text-white"}`}>{fmt(spent)}</span>
                                <span className="text-slate-300">/</span>
                                <span className="text-slate-500">{fmt(b.amount_cents)}</span>
                              </div>
                            </div>
                            <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-1.5">
                              <div className={`h-1.5 rounded-full ${over ? "bg-rose-500" : "bg-brand-green"}`} style={{ width: `${pct}%` }} />
                            </div>
                            <p className={`text-xs mt-1.5 ${over ? "text-rose-500 font-medium" : "text-slate-400"}`}>
                              {over ? `${fmt(Math.abs(left))} over` : `${fmt(left)} left`}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* ── Goals & Debts ── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Goals */}
        <section>
          <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-3">Goals</h2>
          {!goals || goals.length === 0 ? (
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-8 text-center text-sm text-slate-400 dark:text-slate-500">No active goals.</div>
          ) : (
            <div className="space-y-3">
              {goals.map(g => {
                const pct = g.target_amount_cents > 0
                  ? Math.min((g.current_amount_cents / g.target_amount_cents) * 100, 100)
                  : 0;
                return (
                  <div key={g.id} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-4">
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <p className="text-sm font-semibold text-brand-black dark:text-white">{g.name}</p>
                        <p className="text-xs text-slate-400 capitalize">{g.type.replace(/_/g, " ")}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-bold text-brand-black dark:text-white">{fmt(g.current_amount_cents)}</p>
                        <p className="text-xs text-slate-400">of {fmt(g.target_amount_cents)}</p>
                      </div>
                    </div>
                    <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-2">
                      <div className="h-2 rounded-full bg-brand-green transition-all" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex justify-between mt-1.5 text-xs text-slate-400">
                      <span>{pct.toFixed(0)}%</span>
                      {g.target_date && <span>By {new Date(g.target_date + "-01").toLocaleDateString("en-US", { month: "short", year: "numeric" })}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Debts */}
        <section>
          <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-3">Debts</h2>
          {!debts || debts.length === 0 ? (
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-8 text-center text-sm text-slate-400 dark:text-slate-500">No debts tracked.</div>
          ) : (
            <div className="space-y-3">
              {debts.map(d => {
                const paidOff = d.original_balance_cents > 0
                  ? Math.min(((d.original_balance_cents - d.balance_cents) / d.original_balance_cents) * 100, 100)
                  : 0;
                return (
                  <div key={d.id} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-4">
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <p className="text-sm font-semibold text-brand-black dark:text-white">{d.name}</p>
                        <p className="text-xs text-slate-400 capitalize">
                          {d.type.replace(/_/g, " ")}
                          {d.apr_basis_points > 0 && ` · ${(d.apr_basis_points / 100).toFixed(2)}% APR`}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-bold text-rose-600">{fmt(d.balance_cents)}</p>
                        {d.min_payment_cents > 0 && (
                          <p className="text-xs text-slate-400">{fmt(d.min_payment_cents)}/mo min</p>
                        )}
                      </div>
                    </div>
                    {d.original_balance_cents > 0 && (
                      <>
                        <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-2">
                          <div className="h-2 rounded-full bg-brand-green transition-all" style={{ width: `${paidOff}%` }} />
                        </div>
                        <p className="text-xs mt-1.5 text-slate-400">{paidOff.toFixed(0)}% paid off</p>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* ── Recent transactions ── */}
      <section>
        <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-3">Recent Transactions</h2>
        {txDates.length === 0 ? (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-8 text-center text-sm text-slate-400 dark:text-slate-500">No transactions found.</div>
        ) : (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
            {txDates.map(date => (
              <div key={date}>
                <div className="px-6 py-2.5 bg-stone-50 dark:bg-gray-800 border-b border-stone-100 dark:border-gray-700">
                  <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">{formatTxDate(date)}</p>
                </div>
                <div className="divide-y divide-stone-50 dark:divide-gray-800">
                  {txByDate[date]!.map(t => {
                    const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string; icon: string; color: string } | null | undefined;
                    return (
                      <div key={t.id} className="px-6 py-3.5 flex items-center gap-4">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-brand-black dark:text-white truncate">
                            {t.merchant_name ?? t.name}
                          </p>
                          {cat && (
                            <span
                              className="inline-block text-xs px-2 py-0.5 rounded-full mt-0.5"
                              style={{ backgroundColor: `${cat.color}20`, color: cat.color }}
                            >
                              {cat.icon} {cat.name}
                            </span>
                          )}
                        </div>
                        <p className={`text-sm font-semibold shrink-0 ${t.amount_cents < 0 ? "text-brand-green" : "text-brand-black dark:text-white"}`}>
                          {t.amount_cents < 0 ? "+" : ""}
                          {fmt(Math.abs(t.amount_cents))}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── Coaching Notes ─────────────────────────────────────── */}
      <section>
        <CoachingNotesEditor
          clientId={id}
          initialNotes={decryptNote((client as Record<string, unknown>).coaching_notes as string ?? "")}
        />
      </section>
    </div>
  );
}
