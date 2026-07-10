import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { listCoachInvitations } from "@/lib/coach/invitations";
import { getClientLimitState } from "@/lib/coach/limits";
import InviteTabs from "./InviteTabs";
import ResendButton from "./ResendButton";
import CoachCodeCard from "./CoachCodeCard";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Alert from "@/components/ui/Alert";
import Badge from "@/components/ui/Badge";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Invite a Client",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function InviteStatusBadge({ status }: { status: string }) {
  const config: Record<string, { label: string; variant: "emerald" | "neutral" | "rose" }> = {
    accepted: { label: "Accepted",  variant: "emerald" },
    expired:  { label: "Expired",   variant: "neutral" },
    cancelled:{ label: "Cancelled", variant: "neutral" },
    bounced:  { label: "Bounced",   variant: "rose" },
  };
  const { label, variant } = config[status] ?? { label: status, variant: "neutral" };
  return (
    <Badge size="sm" variant={variant}>
      {label}
    </Badge>
  );
}

export default async function CoachInvitePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [invitations, limit, profile] = await Promise.all([
    listCoachInvitations(user.id),
    getClientLimitState(user.id),
    env.DB_CORE
      .prepare(
        `SELECT p.coach_connection_code AS coach_connection_code,
                cp.short_bio           AS short_bio,
                cp.avatar_r2_key       AS avatar_r2_key
         FROM profiles p
         LEFT JOIN coach_profiles cp ON cp.id = p.id
         WHERE p.id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        coach_connection_code: string | null;
        short_bio: string | null;
        avatar_r2_key: string | null;
      }>(),
  ]);

  // Soft nudge: clients see the coach's profile when they receive an invite,
  // so warn (never block) when the photo or bio is still missing.
  const profileIncomplete = !profile?.avatar_r2_key || !profile?.short_bio?.trim();

  const pending = invitations.filter((i) => i.status === "pending");
  const past    = invitations.filter((i) => i.status !== "pending");

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Coach"
        title="Invite a Client"
        backHref="/coach"
        backLabel="Coach home"
        description={
          <>
            You&apos;re using {limit.active} of {limit.limit} slots on your current plan.
            {" "}
            <Link href="/coach/settings?tab=billing" className="underline">Upgrade →</Link>
          </>
        }
      />

      <CoachCodeCard code={profile?.coach_connection_code ?? null} />

      {profileIncomplete && (
        <Alert variant="warning" icon={<span aria-hidden="true">👋</span>} className="mb-6">
          Clients see your profile when they get your invite.{" "}
          {!profile?.avatar_r2_key && !profile?.short_bio?.trim()
            ? "Add a photo and short bio"
            : !profile?.avatar_r2_key
              ? "Add a photo"
              : "Add a short bio"}{" "}
          so the invitation lands with a face and a few words.{" "}
          <Link href="/coach/settings" className="underline font-semibold">Finish your profile →</Link>
          <span className="block text-xs text-warning mt-1">You can still invite clients now — this is just a suggestion.</span>
        </Alert>
      )}

      <Card bordered className="p-6 mb-10">
        <InviteTabs />
      </Card>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Pending Invitations</h2>
        {pending.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 italic">No pending invitations.</p>
        ) : (
          <Card bordered className="overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase text-gray-500 dark:text-ink-50/65">
                <tr>
                  <th className="text-left px-6 py-3">Email</th>
                  <th className="text-left px-6 py-3">Sent</th>
                  <th className="text-left px-6 py-3">Expires</th>
                  <th className="text-right px-6 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {pending.map((i) => (
                  <tr key={i.id} className="border-t border-stone-100 dark:border-white/8">
                    <td className="px-6 py-4 text-brand-black dark:text-ink-50">{i.invited_email}</td>
                    <td className="px-6 py-4 text-gray-500 dark:text-ink-50/65">{formatDate(i.created_at)}</td>
                    <td className="px-6 py-4 text-gray-500 dark:text-ink-50/65">{formatDate(i.expires_at)}</td>
                    <td className="px-6 py-4 text-right">
                      <ResendButton invitationId={i.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </Card>
        )}
      </section>

      {past.length > 0 && (
        <section>
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Past Invitations</h2>
          <Card bordered className="overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full min-w-[400px] text-sm">
              <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase text-gray-500 dark:text-ink-50/65">
                <tr>
                  <th className="text-left px-6 py-3">Email</th>
                  <th className="text-left px-6 py-3">Status</th>
                  <th className="text-left px-6 py-3">Sent</th>
                </tr>
              </thead>
              <tbody>
                {past.map((i) => (
                  <tr key={i.id} className="border-t border-stone-100 dark:border-white/8">
                    <td className="px-6 py-4 text-brand-black dark:text-ink-50">{i.invited_email}</td>
                    <td className="px-6 py-4"><InviteStatusBadge status={i.status} /></td>
                    <td className="px-6 py-4 text-gray-500 dark:text-ink-50/65">{formatDate(i.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </Card>
        </section>
      )}
    </PageShell>
  );
}
