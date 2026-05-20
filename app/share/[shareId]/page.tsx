import type { Metadata } from "next";
import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import { loadActiveLink, buildSharedSummary } from "@/lib/household-share";

export const metadata: Metadata = {
  title:   "Household budget view",
  robots:  { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function fmt(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export default async function SharePage({
  params,
}: {
  params: Promise<{ shareId: string }>;
}) {
  const { shareId } = await params;
  const env  = await getEnvAsync();
  const link = await loadActiveLink(shareId, env);

  if (!link) {
    return (
      <main className="min-h-screen bg-brand-cream flex items-center justify-center p-6">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-sm w-full text-center">
          <div className="text-4xl mb-3" aria-hidden="true">🔒</div>
          <h1 className="text-lg font-bold text-brand-black mb-2">This share link has expired</h1>
          <p className="text-sm text-slate-500 mb-6">
            Ask the person who shared it to create a new link from their Compound settings.
          </p>
          <Link href="/" className="inline-block px-5 py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors">
            Visit makeitcompound.com
          </Link>
        </div>
      </main>
    );
  }

  const summary = await buildSharedSummary(link, env);
  if (!summary) {
    return (
      <main className="min-h-screen bg-brand-cream flex items-center justify-center p-6">
        <p className="text-sm text-slate-500">Could not load the budget view right now.</p>
      </main>
    );
  }

  const { ownerFirstName, currentMonth, budgetSummary: b } = summary;
  const spentPct = b.totalIncome > 0 ? Math.min(Math.round((b.totalSpent / b.totalIncome) * 100), 100) : 0;

  return (
    <main className="min-h-screen bg-brand-cream py-10 px-4">
      <div className="max-w-2xl mx-auto">
        <header className="mb-8">
          <p className="text-xs font-semibold text-brand-green uppercase tracking-widest mb-1">Shared by {ownerFirstName}</p>
          <h1 className="text-2xl lg:text-3xl font-bold text-brand-black">
            {ownerFirstName}&apos;s family budget — {currentMonth}
          </h1>
        </header>

        <section className="bg-white rounded-2xl shadow-sm p-6 mb-6">
          <div className="grid grid-cols-3 gap-4 mb-5">
            <div>
              <p className="text-xs text-slate-500 uppercase tracking-wider mb-1">Income</p>
              <p className="text-xl font-bold text-brand-black">{fmt(b.totalIncome)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500 uppercase tracking-wider mb-1">Spent</p>
              <p className="text-xl font-bold text-rose-600">{fmt(b.totalSpent)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500 uppercase tracking-wider mb-1">Remaining</p>
              <p className="text-xl font-bold text-brand-green">{fmt(b.remainingBudget)}</p>
            </div>
          </div>

          <div
            className="w-full bg-stone-100 rounded-full h-3 overflow-hidden"
            role="progressbar"
            aria-label="Spending vs. income"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={spentPct}
            aria-valuetext={`${spentPct}% of income spent`}
          >
            <div
              className="h-3 rounded-full bg-brand-green transition-all"
              style={{ width: `${spentPct}%` }}
            />
          </div>
          <p className="text-xs text-slate-500 mt-2">{spentPct}% of income spent this month</p>
        </section>

        <section className="bg-white rounded-2xl shadow-sm p-6 mb-8">
          <h2 className="text-sm font-bold text-brand-black uppercase tracking-wider mb-4">
            Top spending categories
          </h2>
          {b.topCategories.length === 0 ? (
            <p className="text-sm text-slate-500">No transactions yet this month.</p>
          ) : (
            <ul className="space-y-4">
              {b.topCategories.map((c) => (
                <li key={c.name}>
                  <div className="flex justify-between items-baseline mb-1">
                    <span className="text-sm font-medium text-brand-black">{c.name}</span>
                    <span className="text-sm font-semibold text-brand-black">{fmt(c.amount)}</span>
                  </div>
                  <div className="w-full bg-stone-100 rounded-full h-2">
                    <div
                      className="h-2 rounded-full bg-brand-green/70"
                      style={{ width: `${Math.min(c.percentOfIncome, 100)}%` }}
                    />
                  </div>
                  <p className="text-xs text-slate-400 mt-1">{c.percentOfIncome}% of monthly income</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <footer className="text-center text-sm text-slate-500">
          <p className="mb-2">Read-only snapshot — no personal transactions shown.</p>
          <Link href="/" className="text-brand-green font-semibold hover:underline">
            Want your own budget view? → makeitcompound.com
          </Link>
        </footer>
      </div>
    </main>
  );
}
