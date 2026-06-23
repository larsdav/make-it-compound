import type { Metadata } from "next";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Admin · Subscriptions",
  robots: { index: false, follow: false },
};

const STATUS_COLORS: Record<string, string> = {
  trialing:   "bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300",
  active:     "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  past_due:   "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  cancelled:  "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
  paused:     "bg-stone-100 text-stone-700",
};

interface SubRow {
  id: string;
  user_id: string;
  plan: string;
  status: string;
  trial_ends_at: string | null;
  current_period_ends_at: string | null;
  created_at: string;
}

export default async function AdminSubscriptionsPage() {
  const env = await getEnvAsync();
  const admin = createAdminClient();
  const [{ results: subs }, { data: authUsers }] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, plan, status, trial_ends_at,
                current_period_ends_at, created_at
         FROM subscriptions
         ORDER BY created_at DESC
         LIMIT 500`,
      )
      .all<SubRow>(),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ]);

  const emailMap = new Map((authUsers?.users ?? []).map((u) => [u.id, u.email ?? null]));

  // Plan-level counts
  const counts = subs.reduce<Record<string, number>>((acc, s) => {
    acc[s.status] = (acc[s.status] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <Heading level={1}>Subscriptions</Heading>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-8">
        {Object.entries(counts).map(([status, count]) => (
          <div key={status} className="bg-white dark:bg-ink-800 rounded-xl p-4 shadow-sm">
            <p className="text-xs text-gray-500 uppercase tracking-wider">{status}</p>
            <p className="text-2xl font-bold mt-1 text-brand-black dark:text-ink-50">{count}</p>
          </div>
        ))}
      </div>

      <div className="bg-white dark:bg-ink-800 rounded-2xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase tracking-wider text-gray-500">
            <tr>
              <th className="text-left px-6 py-3">Email</th>
              <th className="text-left px-6 py-3">Plan</th>
              <th className="text-left px-6 py-3">Status</th>
              <th className="text-left px-6 py-3">Trial Ends</th>
              <th className="text-left px-6 py-3">Renews</th>
            </tr>
          </thead>
          <tbody>
            {subs.map((s) => (
              <tr key={s.id} className="border-t border-stone-100 dark:border-white/8">
                <td className="px-6 py-3 text-brand-black dark:text-ink-50">{emailMap.get(s.user_id) ?? s.user_id.slice(0, 8)}</td>
                <td className="px-6 py-3 text-gray-500">{s.plan}</td>
                <td className="px-6 py-3">
                  <span className={`text-xs px-2 py-0.5 rounded-full capitalize ${STATUS_COLORS[s.status] ?? "bg-stone-100"}`}>{s.status}</span>
                </td>
                <td className="px-6 py-3 text-gray-500">
                  {s.trial_ends_at ? new Date(s.trial_ends_at).toLocaleDateString("en-US", { timeZone: "UTC" }) : "—"}
                </td>
                <td className="px-6 py-3 text-gray-500">
                  {s.current_period_ends_at ? new Date(s.current_period_ends_at).toLocaleDateString("en-US", { timeZone: "UTC" }) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}
