import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getRecurringBillsForUser } from "@/lib/recurring";

export const metadata: Metadata = {
  title: "Bill Calendar",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** Returns "May", "Jun", etc. for a YYYY-MM string. */
function monthLabel(ym: string) {
  const [yr, mo] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(yr, mo - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export default async function BillsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const bills = await getRecurringBillsForUser(user.id, env);

  const now = new Date();
  const thisYM = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  // Build the next 3 calendar months (current + 2 ahead)
  const months: { ym: string; days: number }[] = Array.from({ length: 3 }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
    const yr = d.getUTCFullYear();
    const mo = d.getUTCMonth() + 1;
    return {
      ym:   `${yr}-${String(mo).padStart(2, "0")}`,
      days: new Date(Date.UTC(yr, mo, 0)).getUTCDate(),
    };
  });

  // For each month, place each bill on its typicalDay
  type BillEntry = {
    day:      number;
    merchant: string;
    icon:     string;
    color:    string;
    category: string;
    cents:    number;
    paid:     boolean;
  };

  const byMonth: { ym: string; entries: BillEntry[]; totalCents: number; paidCents: number }[] = months.map(({ ym, days }) => {
    const [yr, mo] = ym.split("-").map(Number) as [number, number];
    const entries: BillEntry[] = bills.map((b) => {
      const day = Math.min(b.typicalDay, days);
      const paid = ym === thisYM && b.seenThisMonth;
      return {
        day,
        merchant: b.merchant,
        icon:     b.icon,
        color:    b.color,
        category: b.category,
        cents:    b.typicalCents,
        paid,
      };
    }).sort((a, b) => a.day - b.day);

    const totalCents = entries.reduce((s, e) => s + e.cents, 0);
    const paidCents  = entries.filter((e) => e.paid).reduce((s, e) => s + e.cents, 0);
    return { ym, entries, totalCents, paidCents };
  });

  const hasData = bills.length > 0;
  const today = now.getUTCDate();

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Planning</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Bill Calendar</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Expected billing dates for your recurring expenses over the next 3 months.
        </p>
      </div>

      {!hasData ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-8 text-center">
          <p className="text-slate-400 text-sm">No recurring bills detected yet — needs at least 3 months of transaction history.</p>
        </div>
      ) : (
        byMonth.map(({ ym, entries, totalCents, paidCents }) => {
          const isCurrentMonth = ym === thisYM;
          const remaining = totalCents - paidCents;

          return (
            <section key={ym}>
              {/* Month header */}
              <div className="flex items-baseline justify-between mb-3">
                <h2 className="text-lg font-bold text-brand-black dark:text-white">{monthLabel(ym)}</h2>
                <div className="text-right">
                  <p className="text-sm font-semibold text-brand-black dark:text-white">{fmt(totalCents)}<span className="text-xs font-normal text-slate-400"> total</span></p>
                  {isCurrentMonth && paidCents > 0 && (
                    <p className="text-xs text-slate-400">{fmt(remaining)} remaining</p>
                  )}
                </div>
              </div>

              <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm divide-y divide-stone-100 dark:divide-gray-800 overflow-hidden">
                {entries.map((e) => {
                  const isPast = isCurrentMonth && e.day < today && !e.paid;
                  return (
                    <div
                      key={e.merchant}
                      className={`flex items-center gap-4 px-5 py-3.5 ${e.paid ? "opacity-50" : ""}`}
                    >
                      {/* Day badge */}
                      <div className={`w-10 h-10 rounded-xl flex flex-col items-center justify-center shrink-0 ${
                        e.paid
                          ? "bg-brand-green/10"
                          : isPast
                            ? "bg-rose-50 dark:bg-rose-950/20"
                            : "bg-stone-50 dark:bg-gray-800"
                      }`}>
                        <span className={`text-xs font-bold leading-none ${
                          e.paid ? "text-brand-green" : isPast ? "text-rose-500" : "text-slate-500 dark:text-slate-400"
                        }`}>
                          {isCurrentMonth
                            ? new Date(Date.UTC(parseInt(ym.slice(0, 4)), parseInt(ym.slice(5, 7)) - 1, e.day))
                                .toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })
                            : new Date(Date.UTC(parseInt(ym.slice(0, 4)), parseInt(ym.slice(5, 7)) - 1, e.day))
                                .toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })
                          }
                        </span>
                        <span className={`text-sm font-bold leading-none mt-0.5 ${
                          e.paid ? "text-brand-green" : isPast ? "text-rose-500" : "text-brand-black dark:text-white"
                        }`}>
                          {e.day}
                        </span>
                      </div>

                      {/* Merchant icon */}
                      <div
                        className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                        style={{ backgroundColor: `${e.color}18` }}
                      >
                        {e.icon}
                      </div>

                      {/* Name + category */}
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm font-medium truncate ${e.paid ? "line-through text-slate-400" : "text-brand-black dark:text-white"}`}>
                          {e.merchant}
                        </p>
                        <p className="text-xs text-slate-400">{e.category}</p>
                      </div>

                      {/* Amount + status */}
                      <div className="text-right shrink-0">
                        <p className="text-sm font-semibold text-brand-black dark:text-white">{fmt(e.cents)}</p>
                        {e.paid && (
                          <p className="text-xs text-brand-green font-medium">Paid ✓</p>
                        )}
                        {isPast && !e.paid && (
                          <p className="text-xs text-rose-500 font-medium">Overdue?</p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })
      )}

      <p className="text-xs text-slate-400 text-center">
        Dates are estimated from your transaction history. Actual charge dates may vary by 1–2 days.
      </p>
    </div>
  );
}
