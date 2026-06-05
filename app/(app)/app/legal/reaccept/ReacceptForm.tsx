"use client";

import { useState } from "react";
import { reacceptLegal } from "./actions";
import { logClientError } from "@/lib/log-client";

/**
 * Client half of the re-acceptance interstitial: an affirmative checkbox + the
 * server action. The server (reacceptLegal) re-verifies `accepted === true`, so
 * this is UX gating only. On success the action redirects to /app; on error it
 * returns a message we surface inline.
 */
export default function ReacceptForm({ docLabels }: { docLabels: string[] }) {
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const agreeText =
    docLabels.length === 1
      ? `the updated ${docLabels[0]}`
      : `the updated ${docLabels.slice(0, -1).join(", ")} and ${docLabels[docLabels.length - 1]}`;

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!accepted) { setError("Please tick the box to accept the updated terms."); return; }
    setError(null);
    setSubmitting(true);
    // On success the server action redirects; if it returns, it's an error.
    try {
      const result = await reacceptLegal({ accepted: true, ua: navigator.userAgent });
      if (result?.error) {
        setError(result.error);
        setSubmitting(false);
      }
    } catch (e) {
      // Server action threw (dropped connection / aborted RPC). The success
      // path is a framework-handled redirect (not a catchable throw here), so
      // landing in this catch means a genuine failure — reset out of the
      // submitting state instead of hanging on the disabled button.
      logClientError("legal.reaccept_failed", e, { module: "legal.reaccept" });
      setError("Couldn't reach the server. Check your connection and try again.");
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3" role="alert">
          {error}
        </p>
      )}
      <label className="flex items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => { setAccepted(e.target.checked); setError(null); }}
          className="mt-0.5 w-4 h-4 rounded border-stone-300 text-brand-green focus:ring-brand-green shrink-0"
        />
        <span className="text-sm text-gray-700 leading-relaxed">
          I have read and agree to {agreeText}.
        </span>
      </label>

      <button
        type="submit"
        disabled={submitting || !accepted}
        className="w-full bg-brand-gold text-brand-black font-bold py-3.5 px-6 rounded-xl hover:bg-amber-400 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {submitting ? "Saving…" : "Accept and continue"}
      </button>
    </form>
  );
}
