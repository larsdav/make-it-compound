"use client";

import { useState } from "react";
import { updateCoachingNotes, sendSummaryEmail } from "@/app/(app)/actions";

export default function CoachingNotesEditor({
  clientId,
  initialNotes,
}: {
  clientId: string;
  initialNotes: string;
}) {
  const [notes, setNotes] = useState(initialNotes);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailStatus, setEmailStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [emailError, setEmailError] = useState<string | null>(null);

  async function handleSave() {
    setSaving(true);
    setSaved(false);
    setError(null);
    const result = await updateCoachingNotes(clientId, notes);
    setSaving(false);
    if (result?.error) { setError(result.error); return; }
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  }

  async function handleSendEmail() {
    setEmailStatus("sending");
    setEmailError(null);
    const result = await sendSummaryEmail(clientId);
    if (result?.error) {
      setEmailStatus("error");
      setEmailError(result.error);
    } else {
      setEmailStatus("sent");
      setTimeout(() => setEmailStatus("idle"), 4000);
    }
  }

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
      <div className="px-6 py-4 border-b border-stone-100 dark:border-gray-800 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Coaching notes</h2>
          <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Private — visible to admins only</p>
        </div>
        <div className="flex items-center gap-2">
          {/* Send summary email */}
          <button
            type="button"
            onClick={handleSendEmail}
            disabled={emailStatus === "sending"}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
              emailStatus === "sent"
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : emailStatus === "error"
                ? "bg-rose-50 text-rose-600 border border-rose-200"
                : "bg-stone-50 text-slate-600 border border-stone-200 hover:border-slate-300"
            } disabled:opacity-50`}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
            </svg>
            {emailStatus === "sending" ? "Sending…" : emailStatus === "sent" ? "Sent!" : "Send summary email"}
          </button>
        </div>
      </div>

      {emailError && (
        <div className="px-6 py-2 bg-rose-50 border-b border-rose-100">
          <p className="text-xs text-rose-600">{emailError}</p>
        </div>
      )}

      <div className="p-6">
        <textarea
          value={notes}
          onChange={e => setNotes(e.target.value)}
          placeholder="Session notes, action items, observations about this client's financial situation…"
          rows={6}
          maxLength={10000}
          className="w-full px-3 py-2.5 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white bg-white dark:bg-gray-800 placeholder:text-slate-300 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-green resize-y min-h-28"
        />
        <div className="flex items-center justify-between mt-3">
          <p className="text-xs text-slate-400">{notes.length}/10,000 characters</p>
          <div className="flex items-center gap-3">
            {saved && <span className="text-xs text-emerald-600 font-medium">✓ Saved</span>}
            {error && <span className="text-xs text-rose-500">{error}</span>}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || notes === initialNotes}
              className="px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save notes"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
