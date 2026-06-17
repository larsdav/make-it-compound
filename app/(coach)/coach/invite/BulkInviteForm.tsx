"use client";

import { useState, useId } from "react";
import { useRouter } from "next/navigation";
import { sendBulkCoachInvites, type BulkInviteResult } from "./actions";
import { BULK_INVITE_MAX } from "@/lib/coach/invite-constants";
import { logClientError } from "@/lib/log-client";

/** Pull every email-looking token out of pasted text or a CSV file. */
function extractEmails(raw: string): string[] {
  const matches = raw.match(/[^\s,;<>"']+@[^\s,;<>"']+\.[^\s,;<>"']+/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    const e = m.trim().toLowerCase().replace(/[.,;]+$/, "");
    if (!seen.has(e)) { seen.add(e); out.push(e); }
  }
  return out;
}

export default function BulkInviteForm() {
  const router = useRouter();
  const textId = useId();
  const msgId  = useId();

  const [text, setText]       = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus]   = useState<"idle" | "sending" | "done">("idle");
  const [result, setResult]   = useState<BulkInviteResult | null>(null);
  const [error, setError]     = useState("");

  const emails = extractEmails(text);
  const overCap = emails.length > BULK_INVITE_MAX;

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const content = await file.text();
    // Append to whatever's already in the box so a coach can mix paste + file.
    setText((prev) => (prev ? `${prev}\n${content}` : content));
    e.target.value = "";
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (emails.length === 0 || overCap) return;
    setStatus("sending");
    setError("");
    setResult(null);
    let res: BulkInviteResult;
    try {
      res = await sendBulkCoachInvites({ emails, personalMessage: message.trim() || undefined });
    } catch (e) {
      // Server action threw (dropped connection / aborted RPC) — reset out of
      // the sending state so the button isn't stuck on a disabled spinner.
      logClientError("coach.bulk_invite_send_failed", e, { module: "coach.invite.bulk" });
      setError("Couldn't reach the server. Check your connection and try again.");
      setStatus("idle");
      return;
    }
    if (!res.ok && res.results.length === 0) {
      setError(res.error ?? "Bulk invite failed.");
      setStatus("idle");
      return;
    }
    setResult(res);
    setStatus("done");
    router.refresh();
  }

  if (status === "done" && result) {
    const failures = result.results.filter((r) => !r.ok);
    return (
      <div className="space-y-4">
        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 px-4 py-3">
          <p className="text-sm font-semibold text-emerald-800 dark:text-emerald-200">
            Sent {result.sent} invitation{result.sent === 1 ? "" : "s"}
            {result.failed > 0 && <span className="text-amber-700"> · {result.failed} need attention</span>}
          </p>
        </div>
        {failures.length > 0 && (
          <div className="rounded-xl border border-stone-200 dark:border-white/5 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase text-gray-500 dark:text-ink-50/65">
                <tr><th className="text-left px-4 py-2">Email</th><th className="text-left px-4 py-2">Issue</th></tr>
              </thead>
              <tbody>
                {failures.map((f) => (
                  <tr key={f.email} className="border-t border-stone-100 dark:border-white/8">
                    <td className="px-4 py-2 text-brand-black dark:text-ink-50">{f.email}</td>
                    <td className="px-4 py-2 text-gray-500 dark:text-ink-50/65">{f.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <button
          type="button"
          onClick={() => { setStatus("idle"); setResult(null); setText(""); setMessage(""); }}
          className="text-sm font-semibold text-brand-green hover:underline"
        >
          Send another batch
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <label htmlFor={textId} className="block">
        <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
          Paste emails or upload a CSV
        </span>
        <textarea
          id={textId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2.5 text-sm resize-y bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50"
          placeholder={"client1@example.com, client2@example.com\nclient3@example.com"}
        />
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 text-sm font-semibold text-brand-green cursor-pointer hover:underline">
          <input type="file" accept=".csv,text/csv,text/plain" onChange={handleFile} className="hidden" />
          Upload CSV
        </label>
        <span className="text-xs text-gray-500 dark:text-ink-50/65">
          We pull every email address out — extra columns and headers are fine.
        </span>
      </div>

      <p className="text-xs text-gray-500 dark:text-ink-50/65">
        {emails.length === 0
          ? "No addresses detected yet."
          : overCap
            ? <span className="text-rose-600 font-semibold">{emails.length} addresses — that&apos;s over the {BULK_INVITE_MAX}-per-batch limit. Trim the list.</span>
            : <><strong className="text-brand-black dark:text-ink-50">{emails.length}</strong> unique address{emails.length === 1 ? "" : "es"} ready to invite.</>}
      </p>

      <label htmlFor={msgId} className="block">
        <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Personal message (optional)</span>
        <textarea
          id={msgId}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={3}
          maxLength={2000}
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2.5 text-sm resize-y bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50"
          placeholder="Included in every invitation email in this batch."
        />
      </label>

      {error && (
        <p className="text-sm text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-4 py-3" role="alert">{error}</p>
      )}

      <button
        type="submit"
        disabled={status === "sending" || emails.length === 0 || overCap}
        className="px-6 py-3 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-bold text-sm hover:bg-brand-green/85 disabled:opacity-60"
      >
        {status === "sending"
          ? "Sending…"
          : emails.length > 0 && !overCap
            ? `Invite ${emails.length} client${emails.length === 1 ? "" : "s"}`
            : "Invite clients"}
      </button>
    </form>
  );
}
