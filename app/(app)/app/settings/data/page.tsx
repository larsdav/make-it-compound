import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import DataExportPanel from "../DataExportPanel";
import DeleteAccountPanel from "../DeleteAccountPanel";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Data & Privacy",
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
      <Link
        href="/app/settings"
        className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
      >
        <span aria-hidden="true">←</span>
        All settings
      </Link>
      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Export Your Data</h2>
        <DataExportPanel email={user.email ?? ""} recentExports={recentExports} />
      </Card>

      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Delete Your Account</h2>
        <DeleteAccountPanel />
      </Card>
    </div>
  );
}
