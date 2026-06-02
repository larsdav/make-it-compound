"use client";

/**
 * Client-side action items card on /app dashboard.
 *
 * Renders only if the client has at least one open or recently-done item
 * from a coach. Lets the client check items off (optimistic), which
 * notifies the coach via the standard activity log.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ActionItem } from "@/lib/coach/action-items";
import { clientSetActionItemStatus } from "@/app/(app)/app/coach-action-items.actions";

interface Props {
  initialItems: ActionItem[];
  coachName:    string | null;
}

function fmtDue(d: string | null): { label: string; tone: "overdue" | "soon" | "later" | "none" } {
  if (!d) return { label: "", tone: "none" };
  const today = new Date().toISOString().slice(0, 10);
  const days = Math.floor((Date.parse(d) - Date.parse(today)) / 86_400_000);
  if (days < 0)   return { label: `${-days}d overdue`, tone: "overdue" };
  if (days === 0) return { label: "due today",         tone: "soon" };
  if (days <= 3)  return { label: `due in ${days}d`,   tone: "soon" };
  return { label: `due ${new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`, tone: "later" };
}

export default function CoachActionItemsCard({ initialItems, coachName }: Props) {
  const router = useRouter();
  const [items, setItems] = useState<ActionItem[]>(initialItems);
  const [pending, startTransition] = useTransition();

  if (items.length === 0) return null;

  function toggle(item: ActionItem) {
    const next: "open" | "done" = item.status === "done" ? "open" : "done";
    setItems((prev) => prev.map((i) =>
      i.id === item.id ? { ...i, status: next, completedAt: next === "done" ? new Date().toISOString() : null } : i,
    ));
    startTransition(async () => {
      const res = await clientSetActionItemStatus({ itemId: item.id, status: next });
      if (!res.ok) {
        setItems((prev) => prev.map((i) => i.id === item.id ? item : i));
        toast.error(res.error);
      } else if (next === "done") {
        toast.success("Nice — your coach can see this is done");
        router.refresh();
      }
    });
  }

  const openCount = items.filter((i) => i.status === "open").length;
  const heading = coachName
    ? `From ${coachName}`
    : "From your coach";

  return (
    <section
      className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm"
      aria-labelledby="coach-action-items-heading"
    >
      <header className="flex items-baseline justify-between mb-3">
        <h2 id="coach-action-items-heading" className="text-sm font-bold text-brand-black dark:text-white">
          {heading}
          {openCount > 0 && (
            <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-green/15 text-brand-green">
              {openCount} to do
            </span>
          )}
        </h2>
      </header>
      <ul className="space-y-2">
        {items.map((item) => {
          const due = fmtDue(item.dueDate);
          const isDone = item.status === "done";
          return (
            <li key={item.id} className="flex items-start gap-3 py-2">
              <button
                type="button"
                onClick={() => toggle(item)}
                disabled={pending}
                aria-label={isDone ? "Mark as not done" : "Mark as done"}
                title={isDone ? "Mark as not done" : "Mark as done"}
                className={`mt-0.5 flex-shrink-0 w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${
                  isDone
                    ? "bg-brand-green border-brand-green text-white"
                    : "border-stone-300 dark:border-gray-600 hover:border-brand-green"
                }`}
              >
                {isDone && <span aria-hidden="true">✓</span>}
              </button>
              <div className="flex-1 min-w-0">
                <p className={`text-sm ${isDone ? "line-through text-slate-400" : "text-brand-black dark:text-white"}`}>
                  {item.title}
                </p>
                {item.detail && !isDone && (
                  <p className="text-xs text-slate-500 mt-0.5">{item.detail}</p>
                )}
                {!isDone && due.label && (
                  <p className={`text-xs mt-1 ${
                    due.tone === "overdue" ? "text-rose-600 font-semibold"
                    : due.tone === "soon"  ? "text-amber-600 font-semibold"
                    : "text-slate-400"
                  }`}>
                    {due.label}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
