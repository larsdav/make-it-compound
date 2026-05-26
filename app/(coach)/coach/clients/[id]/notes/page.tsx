import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { assertCoachAccess } from "@/lib/coach/access";
import { listSessionNotes } from "@/lib/coach/session-notes";
import {
  addSessionNote,
  editSessionNote,
  removeSessionNote,
} from "./actions";

export const metadata: Metadata = {
  title: "Session notes",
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
    <div className="max-w-3xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Coach · session notes</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">
          {client?.full_name ?? "Client"}
        </h1>
        <p className="text-sm text-slate-500 mt-2">
          Coach-private. Encrypted at rest. Your client never sees these notes.{" "}
          <Link href={`/coach/clients/${clientId}`} className="text-brand-green underline">Back to client view →</Link>
        </p>
      </header>

      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-8">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-4">Add a New Note</h2>
        <form action={addSessionNote} className="space-y-3">
          <input type="hidden" name="clientId" value={clientId} />
          <label className="block">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Session date</span>
            <input
              name="sessionDate"
              type="date"
              defaultValue={today}
              max={today}
              className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Note</span>
            <textarea
              name="note"
              required
              minLength={1}
              maxLength={20000}
              rows={6}
              placeholder="What happened in this session? What's the plan for next?"
              className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm resize-y"
            />
          </label>
          <div className="text-right">
            <button type="submit" className="px-4 py-2 rounded-lg bg-brand-green text-white font-semibold text-sm hover:bg-brand-green/85">
              Save note
            </button>
          </div>
        </form>
      </section>

      <section className="space-y-4">
        {notes.length === 0 ? (
          <p className="text-sm text-slate-500 italic">No notes yet.</p>
        ) : notes.map((n) => (
          <article key={n.id} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5">
            <header className="flex items-baseline justify-between mb-2">
              <p className="text-sm font-semibold text-brand-black dark:text-white">{formatDate(n.session_date)}</p>
              <form action={removeSessionNote}>
                <input type="hidden" name="clientId" value={clientId} />
                <input type="hidden" name="noteId"   value={n.id} />
                <button type="submit" className="text-xs text-slate-400 hover:text-rose-600">Delete</button>
              </form>
            </header>
            <form action={editSessionNote} className="space-y-2">
              <input type="hidden" name="clientId" value={clientId} />
              <input type="hidden" name="noteId"   value={n.id} />
              <textarea
                name="note"
                defaultValue={n.note}
                rows={Math.max(3, Math.min(20, n.note.split("\n").length + 1))}
                className="block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm resize-y"
              />
              <div className="text-right">
                <button type="submit" className="text-xs px-3 py-1.5 rounded-lg bg-stone-100 dark:bg-gray-800 hover:bg-stone-200">
                  Save changes
                </button>
              </div>
            </form>
          </article>
        ))}
      </section>
    </div>
  );
}
