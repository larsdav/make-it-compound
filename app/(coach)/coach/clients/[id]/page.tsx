import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { listSessionNotes } from "@/lib/coach/session-notes";
import { listForCoach as listCoachActionItems } from "@/lib/coach/action-items";
import { listForCoach as listDiscussionPoints } from "@/lib/coach/discussion-points";
import DiscussionPointsCard from "@/components/coach/DiscussionPointsCard";
import { listThread as listCoachThread } from "@/lib/coach/messages";
import { listForCoach as listCoachGoalProposals } from "@/lib/coach/goal-proposals";
import { getCadence } from "@/lib/coach/cadence";
import ClientView from "@/components/coach/ClientView";
import SessionNotesPanel from "@/components/coach/SessionNotesPanel";
import ActionItemsPanel from "@/components/coach/ActionItemsPanel";
import SessionBriefCard from "@/components/coach/SessionBriefCard";
import ComplianceExportButton from "@/components/coach/ComplianceExportButton";
import MessageThread from "@/components/coach/MessageThread";
import RealtimeMount from "@/components/portal/RealtimeMount";
import GoalProposalsPanel from "@/components/coach/GoalProposalsPanel";
import CadencePanel from "@/components/coach/CadencePanel";
import SponsorshipPanel from "@/components/coach/SponsorshipPanel";
import OutstandingInvoicesPanel from "@/components/coach/OutstandingInvoicesPanel";
import { getSeatUsage, isSponsoredByCoach } from "@/lib/coach/sponsorship";
import { dbListCoachInvoices, dbListCoachServices } from "@/lib/mutations/coach-payments";
import { coachCanUsePayments } from "@/lib/coach/payments-access";
import AssignmentsPanel from "@/components/coach/AssignmentsPanel";
import SessionNavBar from "@/components/coach/SessionNavBar";
import Card from "@/components/ui/Card";
import Badge from "@/components/ui/Badge";
import CollapsibleSection from "@/components/coach/CollapsibleSection";
import { listAssignmentsForCoach } from "@/lib/coach/assignments";

export const metadata: Metadata = {
  title: "Client · Coach View",
  robots: { index: false, follow: false },
};

/**
 * /coach/clients/[id] — main coach view of a single client.
 *
 * Layout: ClientView (read-only budget / transactions / accounts) on the
 * left, SessionNotesPanel on the right (coach-private, encrypted at rest).
 *
 * Gating: assertCoachAccess + admin-bypass logging.
 */
export default async function CoachClientPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: customerId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const access = await assertCoachAccess(user.id, customerId);
  if (!access.ok) notFound();

  void logCoachAccess({
    coachId:    user.id,
    customerId,
    action:     "view_dashboard",
    isAdmin:    access.isAdminBypass,
    metadata:   { connection_id: access.connectionId, route: "coach/clients" },
  });

  if (!access.isAdminBypass) {
    const { track } = await import("@/lib/analytics/track");
    track(await getEnvAsync(), "coach_client_dashboard_viewed", { userId: user.id, coachId: user.id });
  }

  // Session notes only exist for true coaches viewing their own client.
  // Admin bypass viewers don't see notes — that's a privacy boundary the
  // session-notes spec specifically calls out.
  // Action items DO render for admin bypass (read-only — server actions
  // refuse writes from admin), so they parallel-fetch unconditionally.
  const env = await getEnvAsync();
  const [notes, actionItems, messages, clientProfile, goalProposals, cadence, seatUsage, sponsored, assignments, clientInvoices, coachServices, discussionPoints] = await Promise.all([
    access.isAdminBypass
      ? Promise.resolve([] as Awaited<ReturnType<typeof listSessionNotes>>)
      : listSessionNotes(user.id, customerId),
    listCoachActionItems(user.id, customerId).catch(() => []),
    access.isAdminBypass
      ? Promise.resolve([] as Awaited<ReturnType<typeof listCoachThread>>)
      : listCoachThread(user.id, customerId, 100).catch(() => []),
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(customerId)
      .first<{ full_name: string | null }>()
      .catch(() => null),
    listCoachGoalProposals(user.id, customerId).catch(() => []),
    getCadence(user.id, customerId).catch(() => null),
    getSeatUsage(user.id).catch(() => null),
    isSponsoredByCoach(user.id, customerId).catch(() => false),
    listAssignmentsForCoach(user.id, customerId).catch(() => []),
    dbListCoachInvoices(user.id, customerId).catch(() => []),
    dbListCoachServices(user.id).catch(() => []),
    // Coach-private session-prep flags (like notes) — admin bypass never
    // receives them.
    access.isAdminBypass
      ? Promise.resolve([] as Awaited<ReturnType<typeof listDiscussionPoints>>)
      : listDiscussionPoints(user.id, customerId).catch(() => []),
  ]);

  // Payments plan-tier gate (v1): only a Pro coach can BILL from the client
  // panel. Admins and non-Pro coaches see the invoice history read-only (the
  // panel hides the "Bill client" action when readOnly). Admin bypass is
  // already read-only, so only resolve the plan check for a true coach.
  const canBillClient = access.isAdminBypass
    ? false
    : await coachCanUsePayments(user.id).catch(() => false);

  // Urgency signals for the collapsed sidebar sections (all three groups
  // default closed by design — CollapsibleSection — so each needs a badge
  // count + an auto-open cue when it holds something actionable, otherwise
  // the panel silently hides work the coach needs to see).
  const outstandingInvoiceCount = clientInvoices.filter(
    (inv) => inv.status === "sent" || inv.status === "overdue",
  ).length;
  const pendingAssignmentCount = assignments.filter((a) => a.status === "open").length;
  const pendingProposalCount = goalProposals.filter((p) => p.status === "proposed").length;
  const pendingActionCount = pendingAssignmentCount + pendingProposalCount;
  const sessionOverdue = !!cadence?.nextSessionAt && new Date(cadence.nextSessionAt) <= new Date();
  const sessionPrepBadgeCount = discussionPoints.length;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="min-w-0">
        <SessionBriefCard clientId={customerId} />
        <ClientView
          customerId={customerId}
          backHref="/coach"
          backLabel="All clients"
          isAdminBypass={!!access.isAdminBypass}
          discussionPoints={discussionPoints}
        />
      </div>
      <aside className="lg:sticky lg:top-20 self-start space-y-4">
        <CollapsibleSection
          title="Session prep"
          defaultOpen={sessionPrepBadgeCount > 0 || sessionOverdue}
          badge={
            sessionPrepBadgeCount > 0 ? (
              <Badge size="xs" variant="neutral-outline">{sessionPrepBadgeCount}</Badge>
            ) : sessionOverdue ? (
              <Badge size="xs" variant="rose-outline">Overdue</Badge>
            ) : undefined
          }
        >
          <SessionNavBar customerId={customerId} readOnly={!!access.isAdminBypass} />
          <DiscussionPointsCard customerId={customerId} initialPoints={discussionPoints} />
          <CadencePanel
            customerId={customerId}
            initialCadence={cadence?.cadence ?? null}
            initialNextAt={cadence?.nextSessionAt ?? null}
            readOnly={!!access.isAdminBypass}
          />
        </CollapsibleSection>

        <CollapsibleSection
          title="Money & billing"
          defaultOpen={outstandingInvoiceCount > 0}
          badge={
            outstandingInvoiceCount > 0 ? (
              <Badge size="xs" variant="rose-outline">{outstandingInvoiceCount} due</Badge>
            ) : undefined
          }
        >
          {seatUsage && (
            <SponsorshipPanel
              customerId={customerId}
              initialSponsored={sponsored}
              initialUsage={seatUsage}
              readOnly={!!access.isAdminBypass}
            />
          )}
          <OutstandingInvoicesPanel
            customerId={customerId}
            invoices={clientInvoices}
            services={coachServices}
            readOnly={!!access.isAdminBypass}
            locked={!access.isAdminBypass && !canBillClient}
          />
        </CollapsibleSection>

        <CollapsibleSection
          title="Assignments & goals"
          defaultOpen={pendingActionCount > 0}
          badge={
            pendingActionCount > 0 ? (
              <Badge size="xs" variant="amber">{pendingActionCount} pending</Badge>
            ) : undefined
          }
        >
          <AssignmentsPanel
            customerId={customerId}
            initialAssignments={assignments}
            readOnly={!!access.isAdminBypass}
          />

          <GoalProposalsPanel
            customerId={customerId}
            initialProposals={goalProposals}
            readOnly={!!access.isAdminBypass}
          />
        </CollapsibleSection>

        <ActionItemsPanel customerId={customerId} initialItems={actionItems} />

        {!access.isAdminBypass && (
          <>
            <MessageThread
              viewer="coach"
              customerId={customerId}
              counterpartyName={clientProfile?.full_name ?? null}
              initialMessages={messages}
            />
            <RealtimeMount tables={["coach_messages"]} />
          </>
        )}

        {access.isAdminBypass ? (
          <Card className="p-6 text-sm text-gray-500">
            Session notes hidden — admin bypass does not include the owning coach&apos;s private notes.
          </Card>
        ) : (
          <SessionNotesPanel
            coachId={user.id}
            clientId={customerId}
            initialNotes={notes}
          />
        )}
        <div className="flex items-center justify-between gap-3 text-xs">
          <Link href={`/coach/clients/${customerId}/notes`} className="text-brand-green underline">
            Open full notes →
          </Link>
          {!access.isAdminBypass && (
            <ComplianceExportButton clientId={customerId} clientName={"this client"} />
          )}
        </div>
      </aside>

    </div>
  );
}
