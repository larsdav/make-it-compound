import type { Metadata } from "next";
import Link from "next/link";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import Heading from "@/components/ui/Heading";
import { AiOptOutToggle } from "./AiOptOutToggle";

export const metadata: Metadata = {
  title: "Admin · Users",
  robots: { index: false, follow: false },
};

/**
 * Platform-wide user list. Visible to admin role only (middleware enforces
 * + email match against ADMIN_EMAIL). Use to spot-check signups and to view
 * a customer's data via /coach/[id] (admin must establish a coach_connection
 * first — same rules as any coach).
 */
interface ProfileRow {
  id: string;
  full_name: string | null;
  role: string;
  status: string;
  last_active_at: string | null;
  created_at: string;
  onboarding_completed_at: string | null;
  coach_connection_code: string | null;
  ai_opt_out: number;
}

export default async function AdminUsersPage() {
  const env = await getEnvAsync();
  const admin = createAdminClient();
  const [{ results: profiles }, { data: authUsers }] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, full_name, role, status, last_active_at, created_at,
                onboarding_completed_at, coach_connection_code, ai_opt_out
         FROM profiles
         ORDER BY created_at DESC
         LIMIT 500`,
      )
      .all<ProfileRow>(),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ]);

  const emailMap = new Map((authUsers?.users ?? []).map((u) => [u.id, u.email ?? null]));

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <Heading level={1}>All Users</Heading>
        <p className="text-sm text-gray-500 mt-2">{profiles.length} accounts</p>
      </header>

      <div className="bg-white dark:bg-ink-800 rounded-2xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
        <table className="w-full min-w-[700px] text-sm">
          <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase tracking-wider text-gray-500">
            <tr>
              <th className="text-left px-6 py-3">Name</th>
              <th className="text-left px-6 py-3">Email</th>
              <th className="text-left px-6 py-3">Role</th>
              <th className="text-left px-6 py-3">Created</th>
              <th className="text-left px-6 py-3">Onboarded</th>
              <th className="text-left px-6 py-3">Coach Code</th>
              <th className="text-left px-6 py-3">AI</th>
            </tr>
          </thead>
          <tbody>
            {profiles.map((p) => (
              <tr key={p.id} className="border-t border-stone-100 dark:border-white/8">
                <td className="px-6 py-3 text-brand-black dark:text-ink-50">{p.full_name ?? "—"}</td>
                <td className="px-6 py-3 text-gray-500">{emailMap.get(p.id) ?? "—"}</td>
                <td className="px-6 py-3">
                  <span className="text-xs px-2 py-0.5 rounded-full bg-stone-100 dark:bg-ink-750 capitalize">{p.role}</span>
                </td>
                <td className="px-6 py-3 text-gray-500">{new Date(p.created_at).toLocaleDateString("en-US", { timeZone: "UTC" })}</td>
                <td className="px-6 py-3 text-gray-500">{p.onboarding_completed_at ? "✓" : "—"}</td>
                <td className="px-6 py-3 font-mono text-xs text-brand-green">{p.coach_connection_code ?? ""}</td>
                <td className="px-6 py-3">
                  <AiOptOutToggle userId={p.id} initialOptedOut={p.ai_opt_out === 1} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>

      <p className="mt-6 text-xs text-gray-400">
        To view a user&apos;s data, first establish a coach connection from your settings → coach page, then visit <Link href="/coach" className="text-brand-green hover:underline">/coach</Link>.
      </p>
    </div>
  );
}
