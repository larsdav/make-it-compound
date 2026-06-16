import type { Metadata } from "next";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { listPendingApplications } from "@/lib/coach/access";
import { BUDGET_METHOD_INFO, BUDGET_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";
import { adminApproveCoach, adminRejectCoach } from "./actions";

export const metadata: Metadata = {
  title: "Admin · Coach Applications",
  robots: { index: false, follow: false },
};

function methodLabel(raw: string | null): string {
  if (!raw) return "Not sure yet";
  return (BUDGET_METHODS as readonly string[]).includes(raw)
    ? BUDGET_METHOD_INFO[raw as BudgetMethod].name
    : raw;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}


export default async function CoachApplicationsPage() {
  const applications = await listPendingApplications();
  const pending  = applications.filter((a) => a.applicationStatus === "pending");
  const rejected = applications.filter((a) => a.applicationStatus === "rejected");

  async function approveAction(formData: FormData) {
    "use server";
    const coachId = String(formData.get("coachId") ?? "");
    if (!coachId) return;
    await adminApproveCoach(coachId);
    revalidatePath("/admin/coaches/applications");
    revalidatePath("/admin/coaches");
    revalidatePath("/admin");
  }

  async function rejectAction(formData: FormData) {
    "use server";
    const coachId = String(formData.get("coachId") ?? "");
    const reason  = String(formData.get("reason") ?? "").trim();
    if (!coachId || !reason) return;
    await adminRejectCoach(coachId, reason);
    revalidatePath("/admin/coaches/applications");
    revalidatePath("/admin");
  }

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <Link href="/admin/coaches" className="text-sm text-brand-green hover:underline">← All coaches</Link>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mt-4 mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-ink-50">Coach Applications</h1>
        <p className="text-sm text-gray-500 mt-2">
          {pending.length} pending · {rejected.length} rejected
        </p>
      </header>

      {/* Pending queue */}
      <section className="mb-14">
        <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-4">Pending Review</h2>
        {pending.length === 0 ? (
          <div className="bg-white dark:bg-ink-800 rounded-2xl shadow-sm px-6 py-10 text-center text-sm text-gray-500">
            No pending applications.
          </div>
        ) : (
          <div className="space-y-4">
            {pending.map((app) => (
              <div key={app.id} className="bg-white dark:bg-ink-800 rounded-2xl shadow-sm p-6">
                <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-base font-bold text-brand-black dark:text-ink-50">{app.displayName}</span>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-semibold">Pending</span>
                    </div>
                    <p className="text-sm text-gray-500 mb-3">{app.email ?? "—"}</p>
                    <dl className="gap-y-2 text-sm mb-3">
                      <div className="mb-2">
                        <dt className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-1">Submitted</dt>
                        <dd className="text-gray-700 dark:text-ink-50/80">{formatDate(app.submittedAt)}</dd>
                      </div>
                      <div className="mb-2">
                        <dt className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-1">How They Help People with Money</dt>
                        <dd className="text-sm text-gray-700 dark:text-ink-50/80 leading-relaxed whitespace-pre-wrap">
                          {app.practiceDescription ?? <span className="text-gray-400 italic">Not provided</span>}
                        </dd>
                      </div>
                      {/* Informational only — on approval these seed coach_settings. */}
                      <div className="flex flex-wrap gap-x-8 gap-y-2">
                        <div>
                          <dt className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-1">Preferred Method</dt>
                          <dd className="text-sm text-gray-700 dark:text-ink-50/80">{methodLabel(app.preferredBudgetMethod)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-1">Clients Choose Their Own</dt>
                          <dd className="text-sm text-gray-700 dark:text-ink-50/80">
                            {app.preferredAllowClientChoice === null
                              ? <span className="text-gray-400 italic">Not answered</span>
                              : app.preferredAllowClientChoice ? "Yes" : "No"}
                          </dd>
                        </div>
                      </div>
                    </dl>
                  </div>

                  <div className="flex flex-col gap-2 shrink-0 md:min-w-[200px]">
                    {/* Approve */}
                    <form action={approveAction}>
                      <input type="hidden" name="coachId" value={app.id} />
                      <button
                        type="submit"
                        className="w-full px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-bold hover:bg-brand-green/85"
                      >
                        Approve
                      </button>
                    </form>

                    {/* Reject with reason */}
                    <details className="group">
                      <summary className="cursor-pointer w-full px-4 py-2 rounded-xl border border-rose-200 dark:border-rose-900/40 text-rose-700 dark:text-rose-400 text-sm font-bold text-center hover:bg-rose-50 dark:hover:bg-rose-950/30 list-none select-none">
                        Reject
                      </summary>
                      <form action={rejectAction} className="mt-2 space-y-2">
                        <input type="hidden" name="coachId" value={app.id} />
                        <textarea
                          name="reason"
                          required
                          rows={2}
                          placeholder="Reason for rejection (required, sent to applicant)"
                          className="w-full px-3 py-2 rounded-xl border border-stone-200 bg-white text-sm text-brand-black focus:outline-none focus:ring-2 focus:ring-rose-300 resize-none"
                        />
                        <button
                          type="submit"
                          className="w-full px-4 py-2 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700"
                        >
                          Confirm Rejection
                        </button>
                      </form>
                    </details>

                    <Link
                      href={`/admin/coaches/${app.id}`}
                      className="text-xs text-center text-gray-500 hover:text-brand-green"
                    >
                      Full profile →
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Rejected (reference) */}
      {rejected.length > 0 && (
        <section>
          <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-4">Previously Rejected</h2>
          <div className="bg-white dark:bg-ink-800 rounded-2xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase tracking-wider text-gray-500">
                  <tr>
                    <th className="text-left px-6 py-3">Name</th>
                    <th className="text-left px-6 py-3">Email</th>
                    <th className="text-left px-6 py-3">Submitted</th>
                    <th className="text-right px-6 py-3"></th>
                  </tr>
                </thead>
                <tbody>
                  {rejected.map((app) => (
                    <tr key={app.id} className="border-t border-stone-100 dark:border-white/8">
                      <td className="px-6 py-3 text-brand-black dark:text-ink-50">{app.displayName}</td>
                      <td className="px-6 py-3 text-gray-500">{app.email ?? "—"}</td>
                      <td className="px-6 py-3 text-gray-500">{formatDate(app.submittedAt)}</td>
                      <td className="px-6 py-3 text-right">
                        <Link
                          href={`/admin/coaches/${app.id}`}
                          className="text-sm font-semibold text-brand-green hover:text-brand-gold"
                        >
                          View →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
