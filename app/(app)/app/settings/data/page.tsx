import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import DataExportPanel from "../DataExportPanel";
import DeleteAccountPanel from "../DeleteAccountPanel";

export const metadata: Metadata = {
  title: "Data & privacy",
  robots: { index: false, follow: false },
};

interface ExportRow {
  id:           string;
  format:       "json" | "csv";
  status:       string;
  requested_at: string;
  completed_at: string | null;
}

export default async function DataSettingsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  const recentExportsRes = await env.DB_CORE
    .prepare(
      `SELECT id, format, status, requested_at, completed_at
       FROM data_exports WHERE user_id = ?
       ORDER BY requested_at DESC LIMIT 5`,
    )
    .bind(user.id)
    .all<ExportRow>();

  const recentExports = recentExportsRes.results ?? [];

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Export Your Data</h2>
        <DataExportPanel email={user.email ?? ""} recentExports={recentExports} />
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Delete Your Account</h2>
        <DeleteAccountPanel />
      </div>
    </div>
  );
}
