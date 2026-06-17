"use client";

/**
 * Coach-side homework panel (client detail aside). Create / dismiss
 * assignments and read the client's response notes. V1 is text homework —
 * curriculum/video stays out of scope, on the coach's own external tool.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { Assignment } from "@/lib/coach/assignments";
import {
  createAssignmentAction,
  dismissAssignmentAction,
} from "@/app/(coach)/coach/clients/[id]/assignments.actions";

interface Props {
  customerId:         string;
  initialAssignments: Assignment[];
  readOnly:           boolean;
}

export default function AssignmentsPanel({ customerId, initialAssignments, readOnly }: Props) {
  const router = useRouter();
  const [items, setItems] = useState<Assignment[]>(initialAssignments);
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [pending, startTransition] = useTransition();

  function create() {
    startTransition(async () => {
      const res = await createAssignmentAction({
        customerId,
        title,
        body: body.trim() || undefined,
        dueDate: dueDate || null,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success("Homework assigned — it's on their dashboard now.");
      setComposing(false);
      setTitle("");
      setBody("");
      setDueDate("");
      router.refresh();
    });
  }

  function dismiss(assignment: Assignment) {
    setItems((prev) => prev.filter((i) => i.id !== assignment.id));
    startTransition(async () => {
      const res = await dismissAssignmentAction({ customerId, assignmentId: assignment.id });
      if (!res.ok) {
        setItems((prev) => [assignment, ...prev]);
        toast.error(res.error);
      }
    });
  }

  const visible = items.filter((i) => i.status !== "dismissed");

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200 dark:border-white/8 p-5">
      <header className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50">Homework</h3>
        {!readOnly && !composing && (
          <button
            type="button"
            onClick={() => setComposing(true)}
            className="text-xs font-semibold text-brand-green hover:underline"
          >
            + Assign
          </button>
        )}
      </header>

      {composing && (
        <div className="space-y-2 mb-4">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={140}
            placeholder="Title (e.g. Track every coffee this week)"
            className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-white/10 dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            maxLength={20000}
            placeholder="Instructions — what to do, why it matters, what to bring to the next session."
            className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-white/10 dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="px-3 py-2 rounded-xl border border-stone-200 dark:border-white/10 dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={create}
              disabled={pending || !title.trim()}
              className="px-4 py-2 min-h-[40px] rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-emerald-800 transition-colors disabled:opacity-50"
            >
              {pending ? "Assigning…" : "Assign"}
            </button>
            <button
              type="button"
              onClick={() => setComposing(false)}
              disabled={pending}
              className="px-3 py-2 text-sm text-gray-500 hover:text-gray-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {visible.length === 0 && !composing ? (
        <p className="text-xs text-gray-500 dark:text-ink-50/65">
          No homework assigned. Homework shows on the client&apos;s dashboard with
          your instructions and a note box for their response.
        </p>
      ) : (
        <ul className="space-y-3">
          {visible.map((a) => (
            <li key={a.id} className="border-b border-stone-100 dark:border-white/5 last:border-0 pb-3 last:pb-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className={`text-sm font-medium ${a.status === "done" ? "line-through text-gray-400" : "text-brand-black dark:text-ink-50"}`}>
                    {a.title}
                  </p>
                  <p className="text-xs text-gray-400 mt-0.5">
                    {a.status === "done"
                      ? `Done${a.completedAt ? ` ${new Date(a.completedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}`
                      : a.dueDate
                        ? `Due ${new Date(a.dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`
                        : "Open"}
                  </p>
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => dismiss(a)}
                    disabled={pending}
                    className="text-xs text-gray-400 hover:text-rose-600 flex-shrink-0"
                    title="Remove (hides from the client)"
                  >
                    Remove
                  </button>
                )}
              </div>
              {a.clientNote && (
                <blockquote className="mt-2 px-3 py-2 border-l-2 border-brand-gold bg-brand-cream dark:bg-ink-750 rounded-r-lg text-xs text-gray-700 dark:text-ink-50/80 italic">
                  {a.clientNote}
                </blockquote>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
