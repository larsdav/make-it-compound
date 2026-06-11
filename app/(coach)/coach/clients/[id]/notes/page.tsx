import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { assertCoachAccess } from "@/lib/coach/access";
import { listSessionNotes } from "@/lib/coach/session-notes";
import { sessionTypeForNote, SESSION_TYPE_LABELS } from "@/packages/shared/noteTemplates";
import { AddNoteForm, EditNoteForm, DeleteNoteForm } from "./NoteForms";
import NoteSummaryCallout from "@/components/coach/NoteSummaryCallout";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";

export const metadata: Metadata = {
  title: "Session Notes",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export default async function SessionNotesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: clientId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok) notFound();
  if (access.isAdminBypass) {
    // Admin can't see session notes — privacy boundary. Return 404.
    notFound();
  }

  const env = await getEnvAsync();
  const [client, notes] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(clientId)
      .first<{ full_name: string | null }>(),
    listSessionNotes(user.id, clientId),
  ]);

  const today = new Date().toISOString().slice(0, 10);

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Coach · session notes"
        title={client?.full_name ?? "Client"}
        description={
          <>
            Coach-private. Encrypted at rest. Your client never sees these notes.{" "}
            <Link href={`/coach/clients/${clientId}`} className="text-brand-green underline">Back to client view →</Link>
          </>
        }
      />

      <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6 mb-8">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Add a New Note</h2>
        <AddNoteForm clientId={clientId} today={today} />
      </section>

      <section className="space-y-4">
        {notes.length === 0 ? (
          <p className="text-sm text-gray-500 italic">No notes yet.</p>
        ) : notes.map((n, i) => (
          <article key={n.id} className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5">
            <header className="flex items-baseline justify-between mb-2">
              <div className="flex items-baseline gap-2">
                <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{formatDate(n.session_date)}</p>
                <span className="inline-block text-xs font-semibold px-3 py-1 rounded-full bg-brand-green-light text-brand-green dark:bg-ink-750 dark:text-mint">
                  {SESSION_TYPE_LABELS[sessionTypeForNote(n.note)]}
                </span>
              </div>
              <DeleteNoteForm clientId={clientId} noteId={n.id} />
            </header>
            {i === 0 && <NoteSummaryCallout clientId={clientId} noteId={n.id} />}
            <EditNoteForm clientId={clientId} noteId={n.id} defaultNote={n.note} />
          </article>
        ))}
      </section>
    </PageShell>
  );
}
