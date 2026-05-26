import type { Metadata } from "next";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { approveApplication, rejectApplication } from "./actions";

export const metadata: Metadata = {
  title: "Admin · Coach signups",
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

interface CoachRow {
  id: string;
  display_name: string;
  application_status: string;
  application_data: string | null;
  website: string | null;
  created_at: string;
  approved_at: string | null;
}

export default async function ApplicationsPage() {
  const env = await getEnvAsync();
  const admin = createAdminClient();

  // Two parallel queries: any leftover pending rows (rare under self-serve
  // — only happens if approveCoachApplication failed mid-signup) + the most
  // recent approved coaches for moderation/audit visibility.
  const [pendingRes, approvedRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, display_name, application_status, application_data, website, created_at, approved_at
         FROM coach_profiles
         WHERE application_status = 'pending'
         ORDER BY created_at ASC`,
      )
      .all<CoachRow>(),
    env.DB_CORE
      .prepare(
        `SELECT id, display_name, application_status, application_data, website, created_at, approved_at
         FROM coach_profiles
         WHERE application_status = 'approved'
         ORDER BY approved_at DESC, created_at DESC
         LIMIT 25`,
      )
      .all<CoachRow>(),
  ]);
  const pending  = pendingRes.results ?? [];
  const approved = approvedRes.results ?? [];

  const emailMap = new Map<string, string | null>();
  if (pending.length > 0 || approved.length > 0) {
    const { data: authUsers } = await admin.auth.admin.listUsers({ perPage: 1000 });
    for (const u of authUsers?.users ?? []) emailMap.set(u.id, u.email ?? null);
  }

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Coach Signups</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
          Self-serve sign-up is on — coaches auto-approve on submit. This page is for moderation:
          review recent signups and suspend (reject) anyone who shouldn&apos;t be on the platform.
        </p>
      </header>

      {pending.length > 0 && (
        <section className="mb-10">
          <h2 className="text-sm font-bold text-amber-700 uppercase tracking-wider mb-3">
            Stuck in pending ({pending.length}) — needs manual approval
          </h2>
          <p className="text-xs text-slate-500 mb-3">
            These rows are signups where <code>approveCoachApplication</code> failed mid-flow. Rare. Approve manually to recover.
          </p>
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
        </section>
      )}

      <section>
        <h2 className="text-sm font-bold text-brand-black dark:text-white uppercase tracking-wider mb-3">
          Recently signed up ({approved.length})
        </h2>
        <p className="text-xs text-slate-500 mb-4">
          Last 25 approved coaches. Use the suspend button if a signup shouldn&apos;t be on the platform —
          their dashboard is revoked immediately and they receive your note via email.
        </p>
        {approved.length === 0 ? (
          <div className="bg-white dark:bg-gray-900 rounded-2xl p-10 text-center text-sm text-slate-500">
            No coach signups yet.
          </div>
        ) : (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="text-left px-4 py-3">Coach</th>
                  <th className="text-left px-4 py-3">Email</th>
                  <th className="text-left px-4 py-3">Signed up</th>
                  <th className="text-left px-4 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {approved.map((row) => (
                  <tr key={row.id} className="border-t border-stone-100 dark:border-gray-800">
                    <td className="px-4 py-3 text-brand-black dark:text-white">{row.display_name}</td>
                    <td className="px-4 py-3 text-slate-500">{emailMap.get(row.id) ?? "(no email)"}</td>
                    <td className="px-4 py-3 text-slate-500">{formatDate(row.approved_at ?? row.created_at)}</td>
                    <td className="px-4 py-3">
                      <form action={rejectApplication} className="flex gap-2 items-center">
                        <input type="hidden" name="applicantId" value={row.id} />
                        <input
                          name="reason"
                          type="text"
                          required
                          maxLength={2000}
                          placeholder="Reason"
                          className="flex-1 px-3 py-1.5 rounded-lg border border-stone-200 dark:border-gray-700 text-xs"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 rounded-lg bg-stone-200 dark:bg-gray-800 text-rose-700 dark:text-rose-400 font-semibold text-xs hover:bg-rose-50 whitespace-nowrap"
                        >
                          Suspend
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
