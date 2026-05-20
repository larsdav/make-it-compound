import type { Metadata } from "next";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { approveApplication, rejectApplication } from "./actions";

export const metadata: Metadata = {
  title: "Admin · Coach applications",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

interface ApplicationData {
  background?:            string;
  motivation?:            string;
  existing_client_count?: number;
  website?:               string | null;
  submitted_at?:          string;
}

function parseApplicationData(raw: string | null): ApplicationData {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as ApplicationData;
  } catch {
    return {};
  }
}

interface PendingRow {
  id: string;
  display_name: string;
  application_status: string;
  application_data: string | null;
  website: string | null;
  created_at: string;
}

export default async function ApplicationsPage() {
  const env = await getEnvAsync();
  const admin = createAdminClient();

  const { results: pending } = await env.DB_CORE
    .prepare(
      `SELECT id, display_name, application_status, application_data, website, created_at
       FROM coach_profiles
       WHERE application_status = 'pending'
       ORDER BY created_at ASC`,
    )
    .all<PendingRow>();

  const emailMap = new Map<string, string | null>();
  if (pending.length > 0) {
    const { data: authUsers } = await admin.auth.admin.listUsers({ perPage: 1000 });
    for (const u of authUsers?.users ?? []) emailMap.set(u.id, u.email ?? null);
  }

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Coach applications</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
          Review pending applications for Compound for Coaches. Approving promotes the user to <code>role=&apos;coach&apos;</code>
          and assigns a connection code; rejecting sends a courteous decline with your note.
        </p>
      </header>

      {pending.length === 0 ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-10 text-center text-sm text-slate-500">
          No pending applications.
        </div>
      ) : (
        <div className="space-y-6">
          {pending.map((row) => {
            const data = parseApplicationData(row.application_data);
            const email = emailMap.get(row.id) ?? "(no email)";
            return (
              <article key={row.id} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
                <header className="flex items-baseline justify-between gap-4 mb-4">
                  <div>
                    <h2 className="text-lg font-bold text-brand-black dark:text-white">{row.display_name}</h2>
                    <p className="text-xs text-slate-500">{email}</p>
                  </div>
                  <p className="text-xs text-slate-400">submitted {formatDate(row.created_at)}</p>
                </header>

                {row.website && (
                  <p className="text-sm mb-3"><strong className="text-slate-600">Website:</strong>{" "}
                    <a href={row.website} target="_blank" rel="noopener" className="text-brand-green hover:underline">{row.website}</a>
                  </p>
                )}
                {data.existing_client_count != null && (
                  <p className="text-sm mb-3"><strong className="text-slate-600">Active clients today:</strong> {data.existing_client_count}</p>
                )}
                {data.background && (
                  <section className="mt-3">
                    <p className="text-xs uppercase tracking-wide font-semibold text-slate-500 mb-1">Background</p>
                    <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap">{data.background}</p>
                  </section>
                )}
                {data.motivation && (
                  <section className="mt-3">
                    <p className="text-xs uppercase tracking-wide font-semibold text-slate-500 mb-1">Motivation</p>
                    <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap">{data.motivation}</p>
                  </section>
                )}

                <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <form action={approveApplication}>
                    <input type="hidden" name="applicantId" value={row.id} />
                    <button type="submit" className="w-full px-4 py-2.5 rounded-lg bg-brand-green text-white font-semibold text-sm hover:bg-brand-green/85">
                      Approve
                    </button>
                  </form>
                  <form action={rejectApplication} className="grid grid-cols-1 gap-2">
                    <input type="hidden" name="applicantId" value={row.id} />
                    <input
                      name="reason"
                      type="text"
                      required
                      maxLength={2000}
                      placeholder="Reason (sent to applicant)"
                      className="px-3 py-2 rounded-lg border border-stone-200 dark:border-gray-700 text-sm"
                    />
                    <button type="submit" className="px-4 py-2 rounded-lg bg-stone-200 dark:bg-gray-800 text-rose-700 dark:text-rose-400 font-semibold text-sm hover:bg-rose-50">
                      Reject
                    </button>
                  </form>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
