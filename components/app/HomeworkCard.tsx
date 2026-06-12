"use client";

/**
 * Client-side homework card on /app dashboard (coach_assignments).
 *
 * Renders only when the client has homework from their coach. Each item
 * expands to show the full instructions (markdown rendered as plain
 * paragraphs in v1), a done checkbox, and a response-note box the coach
 * sees on their side.
 */

import { useState, useTransition } from "react";
import { toast } from "sonner";
import type { Assignment } from "@/lib/coach/assignments";
import {
  clientSetAssignmentStatus,
  clientSetAssignmentNote,
} from "@/app/(app)/app/homework.actions";

interface Props {
  initialAssignments: Assignment[];
  coachName:          string | null;
}

export default function HomeworkCard({ initialAssignments, coachName }: Props) {
  const [items, setItems] = useState<Assignment[]>(initialAssignments);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [pending, startTransition] = useTransition();

  if (items.length === 0) return null;

  function toggleDone(item: Assignment) {
    const next: "open" | "done" = item.status === "done" ? "open" : "done";
    setItems((prev) => prev.map((i) =>
      i.id === item.id ? { ...i, status: next, completedAt: next === "done" ? new Date().toISOString() : null } : i,
    ));
    startTransition(async () => {
      const res = await clientSetAssignmentStatus({ assignmentId: item.id, status: next });
      if (!res.ok) {
        setItems((prev) => prev.map((i) => (i.id === item.id ? item : i)));
        toast.error(res.error);
      } else if (next === "done") {
        toast.success("Done — your coach can see it");
      }
    });
  }

  function saveNote(item: Assignment) {
    const note = noteDraft;
    startTransition(async () => {
      const res = await clientSetAssignmentNote({ assignmentId: item.id, note });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, clientNote: note.trim() || null } : i)));
      toast.success("Note saved for your coach");
    });
  }

  const openCount = items.filter((i) => i.status === "open").length;

  return (
    <section
      className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm"
      aria-labelledby="homework-heading"
    >
      <header className="flex items-baseline justify-between mb-3">
        <h2 id="homework-heading" className="text-sm font-bold text-brand-black dark:text-ink-50">
          Homework{coachName ? ` from ${coachName}` : ""}
          {openCount > 0 && (
            <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-gold/15 text-gold-deep dark:text-gold-light">
              {openCount} open
            </span>
          )}
        </h2>
      </header>
      <ul className="space-y-2">
        {items.map((item) => {
          const isDone = item.status === "done";
          const isOpen = expanded === item.id;
          return (
            <li key={item.id} className="py-2 border-b border-stone-100 dark:border-white/5 last:border-0">
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => toggleDone(item)}
                  disabled={pending}
                  aria-label={isDone ? "Mark as not done" : "Mark as done"}
                  className={`mt-0.5 flex-shrink-0 w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${
                    isDone
                      ? "bg-brand-green border-brand-green text-white"
                      : "border-stone-300 dark:border-white/5 hover:border-brand-green"
                  }`}
                >
                  {isDone && <span aria-hidden="true">✓</span>}
                </button>
                <button
                  type="button"
                  className="flex-1 min-w-0 text-left"
                  onClick={() => {
                    setExpanded(isOpen ? null : item.id);
                    setNoteDraft(item.clientNote ?? "");
                  }}
                >
                  <p className={`text-sm ${isDone ? "line-through text-gray-400" : "text-brand-black dark:text-ink-50"}`}>
                    {item.title}
                  </p>
                  {item.dueDate && !isDone && (
                    <p className="text-xs text-gray-400 mt-0.5">
                      Due {new Date(item.dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
                    </p>
                  )}
                </button>
              </div>

              {isOpen && (
                <div className="mt-3 ml-9 space-y-3">
                  {item.body && (
                    <div className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed whitespace-pre-wrap">
                      {item.body}
                    </div>
                  )}
                  <div>
                    <label htmlFor={`hw-note-${item.id}`} className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1">
                      Your note back{coachName ? ` to ${coachName}` : ""}
                    </label>
                    <textarea
                      id={`hw-note-${item.id}`}
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      rows={3}
                      maxLength={2000}
                      placeholder="How did it go?"
                      className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-white/10 dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-brand-green"
                    />
                    <button
                      type="button"
                      onClick={() => saveNote(item)}
                      disabled={pending || noteDraft === (item.clientNote ?? "")}
                      className="mt-1 px-3 py-2 min-h-[36px] rounded-lg bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:bg-emerald-800 transition-colors disabled:opacity-50"
                    >
                      {pending ? "Saving…" : "Save note"}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
