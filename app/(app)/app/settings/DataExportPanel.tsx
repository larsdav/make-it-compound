"use client";

import { useState, useTransition } from "react";
import { requestExport } from "./data-export-actions";

interface RecentExport {
  id:           string;
  format:       "json" | "csv";
  status:       string;
  requested_at: string;
  completed_at: string | null;
}

interface Props {
  email:          string;
  recentExports:  RecentExport[];
}

export default function DataExportPanel({ email, recentExports }: Props) {
  const [format, setFormat] = useState<"json" | "csv">("json");
  const [busy, startTransition] = useTransition();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  function submit() {
    setMessage(null);
    startTransition(async () => {
      try {
        const res = await requestExport({ format });
        if ("error" in res && res.error) {
          // Step-up challenge — bounce through MFA verify, user lands back here.
          const stepUpUrl = (res as { stepUpUrl?: string }).stepUpUrl;
          if (stepUpUrl) {
            window.location.href = stepUpUrl;
            return;
          }
          setMessage({ kind: "error", text: res.error });
          return;
        }
        setMessage({
          kind: "ok",
          text: `We're preparing your ${format.toUpperCase()} export and will email it to ${email} when ready.`,
        });
      } catch {
        setMessage({ kind: "error", text: "Couldn't reach the server. Check your connection and try again." });
      }
    });
  }

  const fmtDate = (iso: string) =>
    new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

  const STATUS_LABELS: Record<string, { label: string; class: string }> = {
    pending:     { label: "Pending",     class: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900/40" },
    processing:  { label: "Processing",  class: "bg-blue-50  text-blue-700  border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900/40"  },
    completed:   { label: "Emailed",     class: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900/40" },
    failed:      { label: "Retrying",    class: "bg-rose-50  text-rose-700  border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900/40"  },
    dead_letter: { label: "Failed",      class: "bg-rose-100 text-rose-800 border-rose-300"  },
  };

  return (
    <div>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-4">
        Download a complete copy of your data — transactions, accounts, budgets,
        goals, debts, and profile information. We&apos;ll generate the file in the
        background and email it to <strong>{email}</strong> when ready (usually within a few minutes).
      </p>

      <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-end mb-4">
        <div className="flex-1 w-full sm:w-auto">
          <label htmlFor="export-format" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">
            Format
          </label>
          <select
            id="export-format"
            value={format}
            onChange={(e) => setFormat(e.target.value as "json" | "csv")}
            disabled={busy}
            className="w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
          >
            <option value="json">JSON (one file, machine-readable)</option>
            <option value="csv">CSV (one file, spreadsheet-friendly)</option>
          </select>
        </div>
        <button
          type="button"
          onClick={submit}
          disabled={busy}
          aria-disabled={busy}
          className="px-4 py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          {busy ? "Queuing…" : "Request Export"}
        </button>
      </div>

      {message && (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          className={
            message.kind === "error"
              ? "text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-3 py-2 mb-4"
              : "text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 rounded-xl px-3 py-2 mb-4"
          }
        >
          {message.text}
        </p>
      )}

      {recentExports.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Recent Exports
          </p>
          <ul className="space-y-1.5">
            {recentExports.map((e) => {
              const meta = STATUS_LABELS[e.status] ?? { label: e.status, class: "bg-stone-50 text-stone-700 border-stone-200" };
              return (
                <li key={e.id} className="flex items-center justify-between text-xs gap-3">
                  <span className="text-gray-600 dark:text-ink-50/65">
                    {e.format.toUpperCase()} · requested {fmtDate(e.requested_at)}
                    {e.completed_at && ` · sent ${fmtDate(e.completed_at)}`}
                  </span>
                  <span className={`px-2 py-0.5 rounded-full border text-xs font-medium ${meta.class}`}>
                    {meta.label}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
