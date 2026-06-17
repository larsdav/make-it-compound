import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { listConnectedCustomers } from "@/lib/coach/access";
import { adminApproveCoach, adminRejectCoach } from "../applications/actions";
import { COACH_PLAN_DISPLAY } from "@/lib/coach/billing";
import type { CoachSubscriptionPlan, SubscriptionStatus } from "@/lib/types/db";

export const metadata: Metadata = {
  title: "Admin · Coach Detail",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * Admin drill-in for a single coach. Surfaces everything we know:
 *   • Identity (profiles row)
 *   • Public-facing coach profile (display name, bio, specialties)
 *   • Subscription state (plan, status, period end)
 *   • Effective client limit + utilisation
 *   • Counts of session notes (never the contents — privacy boundary)
 *   • Counts of invitations (pending / accepted / expired)
 *   • Connected Clients list with link to /admin/clients/[id]
 *
 * Session-note CONTENT remains hidden from admin even though admin has
 * SELECT rights via RLS — we deliberately don't fetch the bodies, only
 * the count, to keep the privacy boundary tight in the UI.
 */
export default async function AdminCoachDetailPage({
  params,
}: {
  params: Promise<{ coachId: string }>;
}) {
  const { coachId } = await params;
  const env = await getEnvAsync();
  const admin = createAdminClient();

  const [
    profile,
    rawCoachProfile,
    subscription,
    customers,
    sessionNoteCountRow,
    invitationRows,
    { data: authUserRes },
  ] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, full_name, role, coach_connection_code, last_active_at, created_at
         FROM profiles WHERE id = ? LIMIT 1`,
      )
      .bind(coachId)
      .first<{
        id: string;
        full_name: string | null;
        role: string;
        coach_connection_code: string | null;
        last_active_at: string | null;
        created_at: string;
      }>(),
    env.DB_CORE
      .prepare(
        `SELECT display_name, bio, specialties, website, application_status,
                is_accepting_clients, client_limit, approved_at,
                practice_description, submitted_at, rejection_reason
         FROM coach_profiles WHERE id = ? LIMIT 1`,
      )
      .bind(coachId)
      .first<{
        display_name: string;
        bio: string | null;
        specialties: string;
        website: string | null;
        application_status: string;
        is_accepting_clients: number;
        client_limit: number;
        approved_at: string | null;
        practice_description: string | null;
        submitted_at: string | null;
        rejection_reason: string | null;
      }>(),
    env.DB_CORE
      .prepare(
        `SELECT plan, status, client_limit, current_period_ends_at,
                covers_client_subscriptions, created_at
         FROM coach_subscriptions WHERE coach_id = ? LIMIT 1`,
      )
      .bind(coachId)
      .first<{
        plan: CoachSubscriptionPlan;
        status: SubscriptionStatus;
        client_limit: number;
        current_period_ends_at: string | null;
        covers_client_subscriptions: number;
        created_at: string;
      }>(),
    listConnectedCustomers(coachId),
    env.DB_SESSIONS
      .prepare("SELECT COUNT(*) AS n FROM session_notes WHERE coach_id = ?")
      .bind(coachId)
      .first<{ n: number }>(),
    env.DB_SESSIONS
      .prepare("SELECT status FROM client_invitations WHERE coach_id = ?")
      .bind(coachId)
      .all<{ status: string }>(),
    admin.auth.admin.getUserById(coachId),
  ]);

  const coachProfile = rawCoachProfile && {
    display_name: rawCoachProfile.display_name,
    bio: rawCoachProfile.bio,
    specialties: ((): string[] => {
      try { return JSON.parse(rawCoachProfile.specialties) as string[]; } catch { return []; }
    })(),
    website: rawCoachProfile.website,
    application_status: rawCoachProfile.application_status,
    is_accepting_clients: rawCoachProfile.is_accepting_clients === 1,
    client_limit: rawCoachProfile.client_limit,
    approved_at: rawCoachProfile.approved_at,
    practice_description: rawCoachProfile.practice_description,
    submitted_at: rawCoachProfile.submitted_at,
    rejection_reason: rawCoachProfile.rejection_reason,
  };
  const sessionNoteCount = sessionNoteCountRow?.n ?? 0;
  const invitations = invitationRows.results ?? [];

  // Allow pending applicants (role='customer') to be viewed so admin can
  // approve/reject from here — they won't have a session-note count yet.
  if (!profile || (!rawCoachProfile && profile.role !== "coach" && profile.role !== "admin")) {
    notFound();
  }
  // Non-coach profiles with no coach_profiles row are not reviewable.
  if (!rawCoachProfile) notFound();

  const email = authUserRes?.user?.email ?? "—";

  // Effective client limit prefers the active subscription's limit, falling
  // back to the coach_profiles default (used before a plan is selected).
  const effectiveLimit = subscription?.status === "active" || subscription?.status === "trialing"
    ? subscription.client_limit
    : (coachProfile?.client_limit ?? 0);
  const utilisationPct = effectiveLimit > 0 ? (customers.length / effectiveLimit) : 0;

  // Invitation breakdown
  const inviteStatus = invitations.reduce<Record<string, number>>((acc, row) => {
    acc[row.status] = (acc[row.status] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10">
      <Link href="/admin/coaches" className="text-sm text-brand-green hover:underline">← All coaches</Link>

      <header className="mt-6 mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin · Coach</p>
        <h1 className="text-3xl font-bold text-brand-black dark:text-ink-50">
          {coachProfile?.display_name ?? profile.full_name ?? "(no name set)"}
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          {email} · {profile.role}
          {profile.coach_connection_code && (
            <> · code <code className="px-1.5 py-0.5 bg-stone-100 dark:bg-ink-750 rounded font-mono text-brand-green">{profile.coach_connection_code}</code></>
          )}
        </p>
        {coachProfile && (
          <div className="mt-3 flex items-center gap-2">
            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${
              coachProfile.application_status === "approved"
                ? "bg-emerald-100 text-emerald-700"
                : coachProfile.application_status === "pending"
                  ? "bg-amber-100 text-amber-700"
                  : "bg-rose-100 text-rose-700"
            }`}>
              <span className="capitalize">{coachProfile.application_status}</span>
            </span>
            {coachProfile.is_accepting_clients ? (
              <span className="text-xs text-emerald-700">Accepting New Clients</span>
            ) : (
              <span className="text-xs text-gray-500">Not Accepting</span>
            )}
          </div>
        )}
      </header>

      {/* Credential + review actions for pending/rejected applicants */}
      {coachProfile && (coachProfile.application_status === "pending" || coachProfile.application_status === "rejected") && (
        <section className="mb-8 bg-white dark:bg-ink-800 rounded-2xl shadow-sm p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Application &amp; Review</h2>
          <dl className="text-sm mb-6 space-y-4">
            <div>
              <dt className="text-xs uppercase tracking-wider font-semibold text-gray-500 mb-1">Submitted</dt>
              <dd className="text-gray-700 dark:text-ink-50/80">{formatDate(coachProfile.submitted_at)}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wider font-semibold text-gray-500 mb-1">How They Help People with Money</dt>
              <dd className="text-sm text-gray-700 dark:text-ink-50/80 leading-relaxed whitespace-pre-wrap">
                {coachProfile.practice_description ?? <span className="text-gray-400 italic">Not provided</span>}
              </dd>
            </div>
            {coachProfile.rejection_reason && (
              <div>
                <dt className="text-xs uppercase tracking-wider font-semibold text-gray-500 mb-1">Rejection Reason</dt>
                <dd className="text-sm text-rose-700">{coachProfile.rejection_reason}</dd>
              </div>
            )}
          </dl>

          {coachProfile.application_status === "pending" && (
            <div className="flex flex-col sm:flex-row gap-3">
              <form action={async () => {
                "use server";
                await adminApproveCoach(coachId);
                revalidatePath(`/admin/coaches/${coachId}`);
                revalidatePath("/admin/coaches/applications");
                revalidatePath("/admin");
              }}>
                <button type="submit" className="px-5 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-bold hover:bg-brand-green/85">
                  Approve
                </button>
              </form>
              <details className="group">
                <summary className="cursor-pointer px-5 py-2 rounded-xl border border-rose-200 dark:border-rose-900/40 text-rose-700 dark:text-rose-400 text-sm font-bold text-center hover:bg-rose-50 dark:hover:bg-rose-950/30 list-none select-none">
                  Reject
                </summary>
                <form action={async (fd: FormData) => {
                  "use server";
                  const reason = String(fd.get("reason") ?? "").trim();
                  if (!reason) return;
                  await adminRejectCoach(coachId, reason);
                  revalidatePath(`/admin/coaches/${coachId}`);
                  revalidatePath("/admin/coaches/applications");
                  revalidatePath("/admin");
                }} className="mt-2 space-y-2">
                  <textarea
                    name="reason"
                    required
                    rows={2}
                    placeholder="Reason for rejection (required, sent to applicant)"
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 bg-white text-sm text-brand-black focus:outline-none focus:ring-2 focus:ring-rose-300 resize-none"
                  />
                  <button type="submit" className="px-5 py-2 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700">
                    Confirm Rejection
                  </button>
                </form>
              </details>
            </div>
          )}
        </section>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        <Stat label="Active Clients" value={`${customers.length} / ${effectiveLimit}`} sub={`${Math.round(utilisationPct * 100)}% of limit`} />
        <Stat label="Subscription"   value={subscription?.plan ? COACH_PLAN_DISPLAY[subscription.plan].name : "—"} sub={subscription?.status ?? "no plan"} />
        <Stat label="Session Notes"  value={String(sessionNoteCount)} sub="content hidden — privacy" />
        <Stat label="Invitations"     value={String(invitations.length)} sub={`${inviteStatus.pending ?? 0} pending`} />
      </div>

      {coachProfile && (coachProfile.bio || coachProfile.specialties.length > 0 || coachProfile.website) && (
        <section className="mb-8 bg-white dark:bg-ink-800 rounded-2xl shadow-sm p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Public Profile</h2>
          {coachProfile.bio && <p className="text-sm text-gray-600 dark:text-ink-50/80 mb-3 whitespace-pre-wrap">{coachProfile.bio}</p>}
          {coachProfile.website && (
            <p className="text-xs mb-2"><strong className="text-gray-600">Website:</strong>{" "}
              <a href={coachProfile.website} target="_blank" rel="noopener" className="text-brand-green hover:underline">{coachProfile.website}</a>
            </p>
          )}
          {coachProfile.specialties.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-2">
              {coachProfile.specialties.map((s) => (
                <span key={s} className="px-2 py-0.5 rounded-full bg-brand-cream text-xs text-brand-black">{s}</span>
              ))}
            </div>
          )}
        </section>
      )}

      {subscription && (
        <section className="mb-8 bg-white dark:bg-ink-800 rounded-2xl shadow-sm p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Subscription</h2>
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <KV label="Plan"           value={subscription.plan ? `${COACH_PLAN_DISPLAY[subscription.plan].name} · $${COACH_PLAN_DISPLAY[subscription.plan].priceUsd}/mo` : "—"} />
            <KV label="Status"         value={subscription.status} />
            <KV label="Client Limit"   value={String(subscription.client_limit)} />
            <KV label="Period End"     value={formatDate(subscription.current_period_ends_at)} />
            <KV label="Covers Clients" value={subscription.covers_client_subscriptions ? "yes" : "no"} />
            <KV label="Started"        value={formatDate(subscription.created_at)} />
          </dl>
        </section>
      )}

      <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Connected Clients</h2>
      <div className="bg-white dark:bg-ink-800 rounded-2xl overflow-hidden shadow-sm">
        {customers.length === 0 ? (
          <p className="px-6 py-8 text-sm text-gray-500 text-center">No active clients.</p>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase tracking-wider text-gray-500">
              <tr>
                <th className="text-left px-6 py-3">Client</th>
                <th className="text-left px-6 py-3">Connected</th>
                <th className="text-right px-6 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.connectionId} className="border-t border-stone-100 dark:border-white/8">
                  <td className="px-6 py-3 text-brand-black dark:text-ink-50">{c.fullName ?? "(no name set)"}</td>
                  <td className="px-6 py-3 text-gray-500">{formatDate(c.connectedAt)}</td>
                  <td className="px-6 py-3 text-right">
                    <Link
                      href={`/admin/clients/${c.customerId}`}
                      className="text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors"
                    >
                      View →
                    </Link>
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

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{label}</p>
      <p className="text-xl font-bold text-brand-black dark:text-ink-50">{value}</p>
      {sub && <p className="text-xs text-gray-400 mt-1">{sub}</p>}
    </div>
  );
}

function KV({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wider font-semibold text-gray-500">{label}</dt>
      <dd className="text-sm text-brand-black dark:text-ink-50 mt-0.5">{value}</dd>
    </div>
  );
}
