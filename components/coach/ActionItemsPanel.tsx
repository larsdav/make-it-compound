"use client";

/**
 * Coach-side action items panel — embedded inside /coach/clients/[id].
 *
 * Mobile-first: stacks under the client view at <lg; sticks to the side
 * on >=lg via the parent grid. Tooltips for icon-only buttons. Optimistic
 * updates with rollback on failure. Empty state nudges the coach to add
 * their first item.
 */

import { useState, useTransition, useId, useMemo } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ActionItem } from "@/lib/coach/action-items";
import {
  createActionItem,
  setActionItemStatusByCoach,
  dismissActionItem,
} from "@/app/(coach)/coach/clients/[id]/action-items.actions";
import Input from "@/components/ui/Input";
import Textarea from "@/components/ui/Textarea";
import Button from "@/components/ui/Button";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  customerId:   string;
  initialItems: ActionItem[];
}

function fmtDue(d: string | null): { label: string; tone: "overdue" | "soon" | "later" | "none" } {
  if (!d) return { label: "No Due Date", tone: "none" };
  const today = new Date().toISOString().slice(0, 10);
  const days = Math.floor((Date.parse(d) - Date.parse(today)) / 86_400_000);
  if (days < 0)  return { label: `${-days}d overdue`, tone: "overdue" };
  if (days === 0) return { label: "Due Today",       tone: "soon" };
  if (days <= 3)  return { label: `Due in ${days}d`, tone: "soon" };
  return { label: new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }), tone: "later" };
}

export default function ActionItemsPanel({ customerId, initialItems }: Props) {
  const router = useRouter();
  const formId = useId();

  const [items, setItems] = useState<ActionItem[]>(initialItems);
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [pending, startTransition] = useTransition();

  const openCount = useMemo(() => items.filter((i) => i.status === "open").length, [items]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    const optimisticId = `tmp-${crypto.randomUUID()}`;
    const optimistic: ActionItem = {
      id:          optimisticId,
      coachId:     "",
      clientId:    customerId,
      title:       t,
      detail:      detail.trim() || null,
      dueDate:     dueDate || null,
      status:      "open",
      completedAt: null,
      createdAt:   new Date().toISOString(),
      updatedAt:   new Date().toISOString(),
    };
    setItems((prev) => [optimistic, ...prev]);
    setTitle(""); setDetail(""); setDueDate(""); setShowForm(false);

    startTransition(async () => {
      try {
        const res = await createActionItem({
          customerId, title: t, detail: detail.trim() || undefined, dueDate: dueDate || undefined,
        });
        if (!res.ok) {
          setItems((prev) => prev.filter((i) => i.id !== optimisticId));
          toast.error(res.error);
        } else {
          toast.success("Action item assigned");
          router.refresh();
        }
      } catch (err) {
        // A THROWN failure (dropped connection, deploy skew) never reaches the
        // `res.ok` branch, so the optimistic row has to be rolled back here too
        // — otherwise it sits in the list looking saved until a reload.
        logClientError("coach.action_item_create_failed", err, { module: "coach.action-items" });
        setItems((prev) => prev.filter((i) => i.id !== optimisticId));
        toastActionError(err, "Couldn't assign the action item. Check your connection and try again.");
      }
    });
  }

  function handleToggle(item: ActionItem) {
    const next: "open" | "done" = item.status === "done" ? "open" : "done";
    setItems((prev) => prev.map((i) =>
      i.id === item.id ? { ...i, status: next, completedAt: next === "done" ? new Date().toISOString() : null } : i,
    ));
    startTransition(async () => {
      try {
        const res = await setActionItemStatusByCoach({ customerId, itemId: item.id, status: next });
        if (!res.ok) {
          setItems((prev) => prev.map((i) => i.id === item.id ? item : i));
          toast.error(res.error);
        }
      } catch (err) {
        logClientError("coach.action_item_status_failed", err, { module: "coach.action-items" });
        setItems((prev) => prev.map((i) => i.id === item.id ? item : i));
        toastActionError(err, "Couldn't update the action item. Check your connection and try again.");
      }
    });
  }

  function handleDismiss(item: ActionItem) {
    if (!confirm(`Remove "${item.title}" from this client's list?`)) return;
    const prev = items;
    setItems((curr) => curr.filter((i) => i.id !== item.id));
    startTransition(async () => {
      try {
        const res = await dismissActionItem({ customerId, itemId: item.id });
        if (!res.ok) {
          setItems(prev);
          toast.error(res.error);
        } else {
          toast.success("Removed");
        }
      } catch (err) {
        logClientError("coach.action_item_dismiss_failed", err, { module: "coach.action-items" });
        setItems(prev);
        toastActionError(err, "Couldn't remove the action item. Check your connection and try again.");
      }
    });
  }

  return (
    <section
      className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm"
      aria-labelledby={`${formId}-heading`}
    >
      <header className="flex items-baseline justify-between mb-1">
        <h2 id={`${formId}-heading`} className="text-sm font-bold text-brand-black dark:text-ink-50">
          Action items
          {openCount > 0 && (
            <span
              className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-green/15 text-brand-green"
              aria-label={`${openCount} open`}
            >
              {openCount} open
            </span>
          )}
        </h2>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline min-h-[32px] px-2"
          title={showForm ? "Cancel" : "Assign a task this client will see in their app"}
        >
          {showForm ? "Cancel" : "+ Add"}
        </button>
      </header>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4">
        Visible to the client in their Compound dashboard.
      </p>

      {showForm && (
        <form onSubmit={handleSubmit} className="space-y-2 mb-4">
          <Input
            type="text"
            aria-label="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What should they do?"
            required
            maxLength={140}
            autoFocus
          />
          <Textarea
            aria-label="Detail (optional)"
            rows={2}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            placeholder="Add context (optional)"
            maxLength={2000}
          />
          <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-ink-50/65">
            Due
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              min={new Date().toISOString().slice(0, 10)}
              className="rounded-lg border border-stone-200 dark:border-white/5 px-2 py-1 text-xs bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50"
            />
          </label>
          <div className="text-right">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={pending}
              disabled={!title.trim()}
            >
              {pending ? "Saving…" : "Assign"}
            </Button>
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div className="text-sm text-gray-500 dark:text-ink-50/65 italic py-4" role="status">
          <p>No action items yet.</p>
          <p className="text-xs mt-1">
            Tasks you assign here show up on the client&apos;s dashboard as a checklist.
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const due = fmtDue(item.dueDate);
            const isDone = item.status === "done";
            return (
              <li
                key={item.id}
                className="flex items-start gap-2 py-2 border-t border-stone-100 dark:border-white/8 first:border-t-0 group"
              >
                <button
                  type="button"
                  onClick={() => handleToggle(item)}
                  disabled={item.id.startsWith("tmp-")}
                  aria-label={isDone ? "Mark as open" : "Mark as done"}
                  title={isDone ? "Mark as open" : "Mark as done"}
                  className={`mt-0.5 flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${
                    isDone
                      ? "bg-brand-green border-brand-green text-white"
                      : "border-stone-300 dark:border-white/5 hover:border-brand-green"
                  }`}
                >
                  {isDone && <span aria-hidden="true" className="text-xs leading-none">✓</span>}
                </button>
                <div className="flex-1 min-w-0">
                  <p className={`text-sm ${isDone ? "line-through text-gray-500 dark:text-ink-50/65" : "text-brand-black dark:text-ink-50"}`}>
                    {item.title}
                  </p>
                  {item.detail && !isDone && (
                    <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 line-clamp-2">{item.detail}</p>
                  )}
                  {!isDone && (
                    <p className={`text-xs mt-1 ${
                      due.tone === "overdue" ? "text-rose-600 dark:text-rose-400 font-semibold"
                      : due.tone === "soon"  ? "text-amber-600 font-semibold"
                      : "text-gray-500 dark:text-ink-50/65"
                    }`}>
                      {due.label}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleDismiss(item)}
                  disabled={item.id.startsWith("tmp-")}
                  aria-label="Remove"
                  title="Remove from client's list"
                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center flex-shrink-0 text-gray-300 hover:text-rose-600 dark:text-ink-50/40 dark:hover:text-rose-400 opacity-0 group-hover:opacity-100 focus:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity"
                >
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
