import type { Metadata } from "next";
import Link from "next/link";
import { createAdminClient } from "@/lib/auth/admin";
import { listAllCoaches, pendingApplicationCount } from "@/lib/coach/access";

export const metadata: Metadata = {
  title: "Admin · Coaches",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * Every coach on the platform.
 *
 * Coaches are NOT a separate table — they're a query over profiles where
 * role IN ('coach', 'admin'). The admin themselves appears in this list
 * because admin implicitly has coach privileges.
 */
export default async function AdminCoachesPage() {
  const admin = createAdminClient();
  const [coaches, { data: authUsers }, pendingCount] = await Promise.all([
    listAllCoaches(),
    admin.auth.admin.listUsers({ perPage: 1000 }),
    pendingApplicationCount(),
  ]);

  const emailMap = new Map((authUsers?.users ?? []).map((u) => [u.id, u.email ?? null]));

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-ink-50">Coaches</h1>
        <p className="text-sm text-gray-500 mt-2">{coaches.length} coach{coaches.length === 1 ? "" : "es"} on the platform</p>
        {pendingCount > 0 && (
          <Link
            href="/admin/coaches/applications"
            className="inline-flex items-center gap-2 mt-3 px-4 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 text-amber-800 dark:text-amber-200 text-sm font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors"
          >
            <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-amber-500 text-white text-xs font-bold">{pendingCount}</span>
            pending application{pendingCount === 1 ? "" : "s"} awaiting review →
          </Link>
        )}
      </header>

      <div className="bg-white dark:bg-ink-800 rounded-2xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
        <table className="w-full min-w-[800px]">
          <thead className="bg-stone-50 dark:bg-ink-750">
            <tr>
              <th className="text-left text-xs font-semibold text-gray-500 uppercase tracking-wider px-6 py-3">Name</th>
              <th className="text-left text-xs font-semibold text-gray-500 uppercase tracking-wider px-6 py-3">Email</th>
              <th className="text-left text-xs font-semibold text-gray-500 uppercase tracking-wider px-6 py-3">Role</th>
              <th className="text-left text-xs font-semibold text-gray-500 uppercase tracking-wider px-6 py-3">Coach Code</th>
              <th className="text-right text-xs font-semibold text-gray-500 uppercase tracking-wider px-6 py-3">Clients</th>
              <th className="text-left text-xs font-semibold text-gray-500 uppercase tracking-wider px-6 py-3">Last Active</th>
              <th className="text-right text-xs font-semibold text-gray-500 uppercase tracking-wider px-6 py-3"></th>
            </tr>
          </thead>
          <tbody>
            {coaches.map((c) => (
              <tr key={c.id} className="border-t border-stone-100 dark:border-white/8">
                <td className="px-6 py-4 text-sm text-brand-black dark:text-ink-50">{c.fullName ?? "(no name set)"}</td>
                <td className="px-6 py-4 text-sm text-gray-500">{emailMap.get(c.id) ?? "—"}</td>
                <td className="px-6 py-4">
                  <span className={`text-xs px-2 py-0.5 rounded-full ${
                    c.role === "admin" ? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300" : "bg-stone-100 text-stone-700 dark:bg-ink-700 dark:text-ink-50/65"
                  }`}>
                    {c.role}
                  </span>
                </td>
                <td className="px-6 py-4 text-sm font-mono text-brand-green">{c.coachConnectionCode ?? ""}</td>
                <td className="px-6 py-4 text-sm text-right font-semibold text-brand-black dark:text-ink-50">{c.clientCount}</td>
                <td className="px-6 py-4 text-sm text-gray-500">{formatDate(c.lastActiveAt)}</td>
                <td className="px-6 py-4 text-right">
                  <Link
                    href={`/admin/coaches/${c.id}`}
                    className="text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors"
                  >
                    View →
                  </Link>
                </td>
              </tr>
            ))}
            {coaches.length === 0 && (
              <tr><td colSpan={7} className="px-6 py-8 text-center text-sm text-gray-500">No coaches yet.</td></tr>
            )}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}
