import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { listThread } from "@/lib/coach/messages";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import MessageThread from "@/components/coach/MessageThread";
import SchedulerEmbed from "@/components/coach/SchedulerEmbed";
import RealtimeMount from "@/components/portal/RealtimeMount";

export const metadata: Metadata = {
  title: "Coach · Messages",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

export default async function ClientCoachThreadPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const connection = await env.DB_CORE
    .prepare(
      `SELECT cc.coach_id, p.full_name AS coach_name, cp.booking_url AS booking_url
       FROM coach_connections cc
       LEFT JOIN profiles p ON p.id = cc.coach_id
       LEFT JOIN coach_profiles cp ON cp.id = cc.coach_id
       WHERE cc.customer_id = ? AND cc.status = 'active' LIMIT 1`,
    )
    .bind(user.id)
    .first<{ coach_id: string; coach_name: string | null; booking_url: string | null }>();

  if (!connection) {
    return (
      <PageShell width="standard">
        <PageHeader eyebrow="Coach" title="Coach Messages" />
        <p className="text-sm text-gray-500 mb-4">
          You&apos;re not connected to a coach yet.
        </p>
        <Link href="/app/find-a-coach" className="text-sm font-semibold text-brand-green underline">
          Find a coach →
        </Link>
      </PageShell>
    );
  }

  const messages = await listThread(connection.coach_id, user.id, 100);

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Coach"
        title="Messages"
        backHref="/app/settings/coach"
        backLabel="Back to coach settings"
      />
      {connection.booking_url && (
        <section className="mb-6 rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 p-4 sm:p-6">
          <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">
            Book a session
          </h3>
          {/* ingest=true: the viewer here is always a connected client, so a
              booking flows back to the coach's next-session pointer + notifies them. */}
          <SchedulerEmbed bookingUrl={connection.booking_url} mode="inline" ingest />
        </section>
      )}
      <MessageThread
        viewer="client"
        customerId={user.id}
        counterpartyName={connection.coach_name}
        initialMessages={messages}
      />
      <RealtimeMount tables={["coach_messages"]} />
    </PageShell>
  );
}
