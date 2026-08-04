"use client";

/**
 * Client-side action-items SUBSECTION, composed inside CoachHubCard
 * (components/app/CoachHubCard.tsx) — the single "From your coach" card.
 * This component owns only its body (no outer card surface/header); the hub
 * supplies the single header + gold accent all three coach subsections share.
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
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  initialItems: ActionItem[];
}

function fmtDue(d: string | null): { label: string; tone: "overdue" | "soon" | "later" | "none" } {
  if (!d) return { label: "", tone: "none" };
  const today = new Date().toISOString().slice(0, 10);
  const days = Math.floor((Date.parse(d) - Date.parse(today)) / 86_400_000);
  if (days < 0)   return { label: `${-days}d overdue`, tone: "overdue" };
  if (days === 0) return { label: "Due Today",         tone: "soon" };
  if (days <= 3)  return { label: `Due in ${days}d`,   tone: "soon" };
  return { label: `Due ${new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`, tone: "later" };
}

export default function CoachActionItemsCard({ initialItems }: Props) {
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
      try {
        const res = await clientSetActionItemStatus({ itemId: item.id, status: next });
        if (!res.ok) {
          setItems((prev) => prev.map((i) => i.id === item.id ? item : i));
          toast.error(res.error);
        } else if (next === "done") {
          toast.success("Nice — your coach can see this is done");
          router.refresh();
        }
      } catch (err) {
        // Un-tick it: a checkbox that stays checked after a failed save tells
        // the client their coach can see it done when the coach cannot.
        logClientError("coach.client_action_item_status_failed", err, { module: "app.coach-action-items" });
        setItems((prev) => prev.map((i) => i.id === item.id ? item : i));
        toastActionError(err, "Couldn't save that. Check your connection and try again.");
      }
    });
  }

  const openCount = items.filter((i) => i.status === "open").length;

  return (
    <div>
      <h3 id="coach-hub-items-heading" className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wide mb-3">
        Action items
        {openCount > 0 && (
          <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-green/15 text-brand-green normal-case tracking-normal">
            {openCount} to do
          </span>
        )}
      </h3>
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
                    : "border-stone-300 dark:border-white/5 hover:border-brand-green"
                }`}
              >
                {isDone && <span aria-hidden="true">✓</span>}
              </button>
              <div className="flex-1 min-w-0">
                <p className={`text-sm ${isDone ? "line-through text-gray-400" : "text-brand-black dark:text-ink-50"}`}>
                  {item.title}
                </p>
                {item.detail && !isDone && (
                  <p className="text-xs text-gray-500 mt-0.5">{item.detail}</p>
                )}
                {!isDone && due.label && (
                  <p className={`text-xs mt-1 ${
                    due.tone === "overdue" ? "text-rose-600 font-semibold"
                    : due.tone === "soon"  ? "text-amber-600 font-semibold"
                    : "text-gray-400"
                  }`}>
                    {due.label}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
