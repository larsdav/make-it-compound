"use client";

/**
 * Client-side homework SUBSECTION, composed inside CoachHubCard
 * (components/app/CoachHubCard.tsx) — the single "From your coach" card.
 * This component owns only its body (no outer card surface/header); the hub
 * supplies the single header + gold accent all three coach subsections share.
 *
 * Renders only when the client has homework from their coach. Each item
 * expands to show the full instructions (markdown rendered as plain
 * paragraphs in v1), a done checkbox, and a response-note box the coach
 * sees on their side.
 */

import { useState, useTransition } from "react";
import { toast } from "sonner";
import type { Assignment } from "@/lib/coach/assignments";
import Textarea from "@/components/ui/Textarea";
import Button from "@/components/ui/Button";
import {
  clientSetAssignmentStatus,
  clientSetAssignmentNote,
} from "@/app/(app)/app/homework.actions";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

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
      try {
        const res = await clientSetAssignmentStatus({ assignmentId: item.id, status: next });
        if (!res.ok) {
          setItems((prev) => prev.map((i) => (i.id === item.id ? item : i)));
          toast.error(res.error);
        } else if (next === "done") {
          toast.success("Done — your coach can see it");
        }
      } catch (err) {
        logClientError("coach.homework_status_failed", err, { module: "app.homework" });
        setItems((prev) => prev.map((i) => (i.id === item.id ? item : i)));
        toastActionError(err, "Couldn't save that. Check your connection and try again.");
      }
    });
  }

  function saveNote(item: Assignment) {
    const note = noteDraft;
    startTransition(async () => {
      try {
        const res = await clientSetAssignmentNote({ assignmentId: item.id, note });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, clientNote: note.trim() || null } : i)));
        toast.success("Note saved for your coach");
      } catch (err) {
        // The item list is only updated on success, so there's nothing to roll
        // back — the draft stays in the open editor for a retry.
        logClientError("coach.homework_note_failed", err, { module: "app.homework" });
        toastActionError(err, "Couldn't save the note. Check your connection and try again — your text is still here.");
      }
    });
  }

  const openCount = items.filter((i) => i.status === "open").length;

  return (
    <div>
      <h3 id="coach-hub-homework-heading" className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wide mb-3">
        Homework
        {openCount > 0 && (
          <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-gold/15 text-gold-deep dark:text-gold-light normal-case tracking-normal">
            {openCount} open
          </span>
        )}
      </h3>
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
                    <Textarea
                      id={`hw-note-${item.id}`}
                      label={`Your note back${coachName ? ` to ${coachName}` : ""}`}
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      rows={3}
                      maxLength={2000}
                      placeholder="How did it go?"
                    />
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      className="mt-1"
                      onClick={() => saveNote(item)}
                      disabled={pending || noteDraft === (item.clientNote ?? "")}
                      loading={pending}
                    >
                      {pending ? "Saving…" : "Save note"}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
