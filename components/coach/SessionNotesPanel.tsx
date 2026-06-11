/**
 * Session-notes side panel for the coach client view.
 *
 * Server component — receives the decrypted notes from the parent so we
 * don't re-fetch on render. Render-only; mutations go to /coach/clients/[id]/notes.
 */

import Link from "next/link";
import type { SessionNoteRow } from "@/lib/coach/session-notes";

interface Props {
  coachId:      string;
  clientId:     string;
  initialNotes: SessionNoteRow[];
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export default function SessionNotesPanel({ clientId, initialNotes }: Props) {
  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm">
      <header className="flex items-baseline justify-between mb-3">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Session Notes</h2>
        <Link href={`/coach/clients/${clientId}/notes`} className="text-xs text-brand-green dark:text-emerald-400 underline">
          Edit
        </Link>
      </header>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4">Coach-private · encrypted</p>

      {initialNotes.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 italic">No notes yet.</p>
      ) : (
        <ul className="space-y-3">
          {initialNotes.slice(0, 5).map((n) => (
            <li key={n.id} className="text-sm">
              <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1">{formatDate(n.session_date)}</p>
              <p className="text-gray-700 dark:text-ink-50/80 line-clamp-3 whitespace-pre-wrap">{n.note}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
