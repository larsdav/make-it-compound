"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { sendCoachInvite } from "./actions";
import { logClientError } from "@/lib/log-client";

export default function InviteForm() {
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError]   = useState("");
  const router = useRouter();

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("sending");
    setError("");
    const form = e.currentTarget;
    try {
      const result = await sendCoachInvite(new FormData(form));
      if (result.ok) {
        setStatus("sent");
        form.reset();
        // revalidatePath inside the action only invalidates the cache; the
        // current route doesn't re-fetch until we tell it to. Without this
        // the pending-invitations list above the form stays stale until the
        // coach navigates away and back.
        router.refresh();
      } else {
        setError(result.error);
        setStatus("error");
      }
    } catch (e) {
      // Server action threw (dropped connection / aborted RPC) — reset out of
      // the sending state so the button isn't stuck on a disabled spinner.
      logClientError("coach.invite_send_failed", e, { module: "coach.invite" });
      setError("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 max-w-lg">
      <label className="block">
        <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Client Email</span>
        <input
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="email"
          inputMode="email"
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2.5 text-sm"
          placeholder="them@example.com"
        />
      </label>
      <label className="block">
        <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Personal message (optional)</span>
        <textarea
          name="personalMessage"
          rows={4}
          maxLength={2000}
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2.5 text-sm resize-y"
          placeholder="Quick note to your client — included in the invitation email."
        />
      </label>

      {error && (
        <p className="text-sm text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-4 py-3" role="alert">
          {error}
        </p>
      )}
      {status === "sent" && (
        <p className="text-sm text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-xl px-4 py-3">
          Invitation sent. It expires in 7 days.
        </p>
      )}

      <button
        type="submit"
        disabled={status === "sending"}
        className="px-6 py-3 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-bold text-sm hover:bg-brand-green/85 disabled:opacity-60"
      >
        {status === "sending" ? "Sending…" : "Send invitation"}
      </button>
    </form>
  );
}
