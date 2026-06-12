"use client";

/**
 * Bucket → goal/debt link picker (migration 0099) — embedded in the inline
 * edit panel of the envelope + zero-based dashboards (canEdit/owner only).
 *
 * Lets the owner link the bucket to a MANUAL goal or debt so transactions
 * mapped into it auto-apply (debt balance decrements / goal progress grows;
 * remapping away reverses). Account-linked targets are excluded client-side
 * (and rejected server-side with the stable code `target_not_linkable`) —
 * their balances update automatically already.
 *
 * Targets load lazily on first expand (GET /api/goals + /api/debts); saves go
 * through POST/DELETE /api/settings/budget/method-links.
 */

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { parseDollarsToCents } from "@/components/budget/targets/currency";
import { fmtCents } from "@/lib/format";
import type {
  DebtsResponse,
  GoalsResponse,
  MethodBucketLinkedTargetWire,
  MethodBucketLinkSaveResponse,
} from "@/schemas/api/responses";

type TargetOption = { kind: "debt" | "goal"; id: string; name: string };
type ApplyMode = "full" | "fixed" | "principal";

const inputClass =
  "px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

export default function BucketLinkPicker({
  method,
  bucketId,
  linked,
  onSaved,
}: {
  method:   "envelope" | "zero_based";
  bucketId: string;
  /** The bucket's current link from the summary payload; null = none. */
  linked:   MethodBucketLinkedTargetWire | null;
  /** Refetch the summary so the chip/row reconciles. */
  onSaved:  () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [options, setOptions] = useState<TargetOption[] | null>(null);
  // True when the caller HAS goals/debts but every one is account-linked —
  // the empty state then explains the exclusion instead of "create one".
  const [allAccountLinked, setAllAccountLinked] = useState(false);
  const [selection, setSelection] = useState(linked ? `${linked.kind}:${linked.id}` : "");
  const [applyMode, setApplyMode] = useState<ApplyMode>(linked?.applyMode ?? "full");
  const [fixedAmount, setFixedAmount] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadOptions() {
    try {
      const [goalsRes, debtsRes] = await Promise.all([fetch("/api/goals"), fetch("/api/debts")]);
      if (!goalsRes.ok || !debtsRes.ok) throw new Error("load failed");
      const goals = (await goalsRes.json()) as GoalsResponse;
      const debts = (await debtsRes.json()) as DebtsResponse;
      // Manual targets only — account-linked ones update automatically.
      const manual: TargetOption[] = [
        ...debts.debts.filter((d) => !d.accountId)
          .map((d): TargetOption => ({ kind: "debt", id: d.id, name: d.name })),
        ...goals.goals.filter((g) => !g.accountId && g.status === "active")
          .map((g): TargetOption => ({ kind: "goal", id: g.id, name: g.title })),
      ];
      setAllAccountLinked(
        manual.length === 0 && (debts.debts.length > 0 || goals.goals.length > 0),
      );
      setOptions(manual);
    } catch {
      // Leave options null and collapse so the next expand retries the load.
      setOptions(null);
      setExpanded(false);
      toast.error("Couldn't load your goals and debts. Please try again.");
    }
  }

  function toggle() {
    setExpanded((s) => !s);
    if (!expanded && options === null) void loadOptions();
  }

  const selectedKind = (selection.split(":")[0] || null) as "debt" | "goal" | null;

  async function save() {
    if (!selection) return;
    const [targetKind, targetId] = selection.split(":") as ["debt" | "goal", string];
    const fixedCents = applyMode === "fixed" ? parseDollarsToCents(fixedAmount) : null;
    if (applyMode === "fixed" && (fixedCents === null || fixedCents <= 0)) {
      toast.error("Enter the fixed amount to apply each time");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/settings/budget/method-links", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({
          method, bucketId, targetKind, targetId, applyMode,
          fixedAmountCents: fixedCents,
        }),
      });
      if (!res.ok) {
        toast.error("Couldn't save that link. Please try again.");
        return;
      }
      const saved = (await res.json()) as MethodBucketLinkSaveResponse;
      toast.success(
        saved.backAppliedCents
          ? `Linked — ${fmtCents(saved.backAppliedCents)} already spent this month applied`
          : "Linked — transactions in this bucket now count toward it",
      );
      setExpanded(false);
      onSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      const res = await fetch("/api/settings/budget/method-links", {
        method:  "DELETE",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ method, bucketId }),
      });
      if (!res.ok) {
        toast.error("Couldn't remove that link. Please try again.");
        return;
      }
      toast.success("Link removed");
      setSelection("");
      setExpanded(false);
      onSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="basis-full">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="text-xs font-semibold text-brand-green dark:text-mint hover:underline min-h-[28px]"
      >
        {linked ? `Linked to ${linked.name} · change` : "Link to a goal or debt"}
      </button>
      {expanded && options !== null && options.length === 0 && (
        <p className="mt-2 text-xs text-gray-500 dark:text-ink-50/65">
          {allAccountLinked ? (
            <>
              Your goals and debts are all tied to connected accounts — they update on their
              own and don&apos;t need a link. Create a manually-tracked{" "}
              <Link href="/app/goals" className="font-semibold text-brand-green dark:text-mint hover:underline">goal or debt</Link>
              {" "}to link it here.
            </>
          ) : (
            <>
              No goals or debts to link yet — create one on the{" "}
              <Link href="/app/goals" className="font-semibold text-brand-green dark:text-mint hover:underline">Goals &amp; Debts</Link>
              {" "}page first.
            </>
          )}
        </p>
      )}
      {expanded && (options === null || options.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`bucket-link-${bucketId}`}>Goal or debt to link</label>
          <select
            id={`bucket-link-${bucketId}`}
            value={selection}
            onChange={(e) => {
              setSelection(e.target.value);
              const kind = e.target.value.split(":")[0];
              // Principal mode is debt-only — reset when switching to a goal.
              if (kind === "goal" && applyMode === "principal") setApplyMode("full");
            }}
            disabled={options === null}
            className={`${inputClass} min-w-[180px]`}
          >
            <option value="" disabled>
              {options === null ? "Loading…" : "Pick a goal or debt…"}
            </option>
            {options && options.filter((o) => o.kind === "debt").length > 0 && (
              <optgroup label="Debts">
                {options.filter((o) => o.kind === "debt").map((o) => (
                  <option key={o.id} value={`debt:${o.id}`}>{o.name}</option>
                ))}
              </optgroup>
            )}
            {options && options.filter((o) => o.kind === "goal").length > 0 && (
              <optgroup label="Goals">
                {options.filter((o) => o.kind === "goal").map((o) => (
                  <option key={o.id} value={`goal:${o.id}`}>{o.name}</option>
                ))}
              </optgroup>
            )}
          </select>
          <label className="sr-only" htmlFor={`bucket-link-mode-${bucketId}`}>How much to apply</label>
          <select
            id={`bucket-link-mode-${bucketId}`}
            value={applyMode}
            onChange={(e) => setApplyMode(e.target.value as ApplyMode)}
            className={`${inputClass} w-44`}
          >
            <option value="full">Apply full amount</option>
            <option value="fixed">Apply a fixed amount</option>
            {selectedKind !== "goal" && <option value="principal">Principal only (uses APR)</option>}
          </select>
          {applyMode === "fixed" && (
            <>
              <label className="sr-only" htmlFor={`bucket-link-fixed-${bucketId}`}>Fixed amount in dollars</label>
              <input
                id={`bucket-link-fixed-${bucketId}`}
                inputMode="decimal"
                placeholder="$ each time"
                value={fixedAmount}
                onChange={(e) => setFixedAmount(e.target.value)}
                className={`${inputClass} w-28`}
              />
            </>
          )}
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || !selection}
            className="px-3 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[36px]"
          >
            {busy ? "Saving…" : "Save link"}
          </button>
          {linked && (
            <button
              type="button"
              onClick={() => void remove()}
              disabled={busy}
              className="px-3 py-2 rounded-xl text-sm font-semibold text-gray-500 dark:text-ink-50/65 hover:text-rose-600 disabled:opacity-50 min-h-[36px]"
            >
              Remove link
            </button>
          )}
          <p className="basis-full text-xs text-gray-500 dark:text-ink-50/65">
            Spending assigned here will automatically count toward the linked {selectedKind === "goal" ? "goal" : "debt"};
            moving a transaction out reverses it. Targets tied to a connected account update on their own and can&apos;t be linked.
          </p>
        </div>
      )}
    </div>
  );
}
