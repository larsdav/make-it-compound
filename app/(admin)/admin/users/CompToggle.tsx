"use client";

import { useState, useTransition } from "react";
import { adminSetComp } from "./actions";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

/**
 * Per-user comp (complimentary subscription) control on the admin users
 * table — full app access + Plus with no Paddle subscription.
 *
 * Granting requires a reason (an unexplained comp row is the exact problem
 * migration 0148 exists to fix), so unlike the AI toggle this is a two-step
 * flip: click → inline reason input → Save. Revoking confirms first.
 */
export function CompToggle({
  userId,
  initialComped,
  initialReason,
}: {
  userId: string;
  initialComped: boolean;
  initialReason: string | null;
}) {
  const [comped, setComped] = useState(initialComped);
  const [reason, setReason] = useState(initialReason);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const save = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setError("A reason is required.");
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        const result = await adminSetComp(userId, true, trimmed);
        if (result.ok) {
          setComped(true);
          setReason(trimmed);
          setEditing(false);
          setDraft("");
        } else {
          setError(result.error);
        }
      } catch (err) {
        // Editor stays open with the typed reason — grantComp is audited even on
        // refusal, so a silent failure here would hide a real access change.
        logClientError("admin.comp_grant_failed", err, { module: "admin.users" });
        setError(toastActionError(err, "Couldn't save the comp. Check your connection and try again — the account is unchanged."));
      }
    });
  };

  const revoke = () => {
    if (!window.confirm("Revoke this comp? The user loses app access unless another source covers them.")) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await adminSetComp(userId, false);
        if (result.ok) {
          setComped(false);
          setReason(null);
        } else {
          setError(result.error);
        }
      } catch (err) {
        logClientError("admin.comp_revoke_failed", err, { module: "admin.users" });
        setError(toastActionError(err, "Couldn't revoke the comp. Check your connection and try again — the account is unchanged."));
      }
    });
  };

  if (editing) {
    return (
      <div className="flex flex-col gap-1">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") { setEditing(false); setError(null); }
          }}
          placeholder="Reason (required)"
          autoFocus
          className="text-xs px-2 py-1 rounded border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 w-44"
        />
        <div className="flex gap-2">
          <button type="button" onClick={save} disabled={pending} className="text-[10px] text-brand-green hover:underline disabled:opacity-50">
            Save
          </button>
          <button type="button" onClick={() => { setEditing(false); setError(null); }} className="text-[10px] text-gray-500 hover:underline">
            Cancel
          </button>
        </div>
        {error && <p className="text-[10px] text-red-600">{error}</p>}
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => (comped ? revoke() : setEditing(true))}
        disabled={pending}
        aria-pressed={comped}
        className={`text-xs px-2 py-0.5 rounded-full transition-colors disabled:opacity-50 ${
          comped
            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
            : "bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50"
        }`}
        title={comped ? `Comped: ${reason ?? "—"} — click to revoke` : "Not comped — click to grant free lifetime access + Plus"}
      >
        {comped ? "Comp" : "—"}
      </button>
      {error && <p className="text-[10px] text-red-600 mt-1">{error}</p>}
    </div>
  );
}
