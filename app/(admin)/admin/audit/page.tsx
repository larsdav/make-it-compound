import type { Metadata } from "next";
import { getEnvAsync } from "@/lib/cf-context";
import { getRequestProfile } from "@/lib/auth/request-profile";

export const metadata: Metadata = {
  title: "Admin · Audit log",
  robots: { index: false, follow: false },
};

interface RawAuditRow {
  id: string;
  user_id: string | null;
  action: string;
  target_user_id: string | null;
  metadata: string;
  created_at: string;
}

export default async function AuditLogPage() {
  const env = await getEnvAsync();

  // Render timestamps in the admin's preferred timezone (falls back to UTC).
  // The middleware stamps the profile onto x-mic-profile for portal routes;
  // getRequestProfile reads it without a D1 round-trip.
  const profile = await getRequestProfile();
  const timeZone = profile?.preferredTimezone || "UTC";

  const { results } = await env.DB_AUDIT
    .prepare(
      `SELECT id, user_id, action, target_user_id, metadata, created_at
       FROM audit_log
       ORDER BY created_at DESC
       LIMIT 200`,
    )
    .all<RawAuditRow>();

  const rows = (results ?? []).map((r) => {
    let metadata: unknown = {};
    try { metadata = JSON.parse(r.metadata); } catch { metadata = {}; }
    return { ...r, metadata };
  });

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
          Admin
        </p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white leading-tight">
          Audit log
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
          Append-only record of admin actions. Most recent 200.
        </p>
      </header>

      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
        {rows.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">No entries yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[500px]">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                <tr>
                  <th className="text-left px-6 py-3 whitespace-nowrap">When</th>
                  <th className="text-left px-6 py-3">Action</th>
                  <th className="text-left px-6 py-3">Metadata</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-gray-800">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-6 py-3 text-slate-500 dark:text-slate-400 whitespace-nowrap text-xs">
                      {new Date(r.created_at).toLocaleString("en-US", { timeZone, timeZoneName: "short" })}
                    </td>
                    <td className="px-6 py-3 font-medium text-brand-black dark:text-white">{r.action}</td>
                    <td className="px-6 py-3 text-slate-500 dark:text-slate-400 font-mono text-xs max-w-[240px] truncate">
                      {JSON.stringify(r.metadata)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
