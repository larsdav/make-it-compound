"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { logClientError } from "@/lib/log-client";
import { fetchJson } from "@/lib/fetch-json";

interface Invite {
  id: string;
  email: string;
  token: string;
  first_name: string | null;
  last_name: string | null;
  household_size: number | null;
  expires_at: string;
  redeemed_at: string | null;
  created_at: string;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

function InviteRow({ inv }: { inv: Invite }) {
  const router = useRouter();
  const [resending, setResending] = useState(false);
  const [result, setResult] = useState<{ url: string; expires: string; emailSent: boolean } | null>(null);
  const [error, setError] = useState("");

  const expired = new Date(inv.expires_at) < new Date();
  const redeemed = !!inv.redeemed_at;
  const status = redeemed
    ? { label: "Redeemed", cls: "bg-brand-green-light text-brand-green" }
    : expired
      ? { label: "Expired", cls: "bg-stone-100 text-gray-500" }
      : { label: "Pending", cls: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300" };

  async function handleResend() {
    setResending(true);
    setError("");
    setResult(null);
    let res: Awaited<ReturnType<typeof fetchJson<{ error?: string; inviteUrl?: string; expiresAt?: string; emailSent?: boolean }>>>;
    try {
      res = await fetchJson("/api/admin/invite/resend", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ id: inv.id }),
      });
    } catch (e) {
      // fetch rejected / timed out — dropped connection or stalled server.
      // Without this the "Resending…" button stays disabled forever.
      logClientError("admin.invite_resend_failed", e, { module: "admin.invites.table" });
      setResending(false);
      setError("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    const data = res.data ?? {};
    setResending(false);
    if (!res.ok) { setError(data.error ?? "Failed to resend."); return; }
    setResult({ url: data.inviteUrl ?? "", expires: data.expiresAt ?? "", emailSent: data.emailSent ?? false });
    router.refresh();
  }

  return (
    <>
      <tr className="hover:bg-stone-50 dark:hover:bg-ink-750">
        <td className="px-6 py-4">
          {(inv.first_name || inv.last_name) && (
            <p className="font-medium text-brand-black dark:text-ink-50">
              {[inv.first_name, inv.last_name].filter(Boolean).join(" ")}
              {inv.household_size ? (
                <span className="ml-1.5 text-xs text-gray-400">· {inv.household_size} person{inv.household_size !== 1 ? "s" : ""}</span>
              ) : null}
            </p>
          )}
          <p className="text-sm text-gray-500 dark:text-ink-50/65 truncate max-w-[200px]">{inv.email}</p>
        </td>
        <td className="px-6 py-4">
          <span className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${status.cls}`}>
            {status.label}
          </span>
        </td>
        <td className="px-6 py-4 text-gray-500 dark:text-ink-50/65">{formatDate(inv.created_at)}</td>
        <td className="px-6 py-4 text-gray-500 dark:text-ink-50/65">{formatDate(inv.expires_at)}</td>
        <td className="px-6 py-4">
          {!redeemed && (
            <button
              type="button"
              onClick={handleResend}
              disabled={resending}
              className="text-xs font-semibold text-brand-green hover:text-emerald-800 disabled:opacity-50 transition-colors"
            >
              {resending ? "Sending…" : "Resend"}
            </button>
          )}
        </td>
      </tr>
      {(result || error) && (
        <tr>
          <td colSpan={5} className="px-6 pb-4">
            {error && (
              <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                {error}
              </p>
            )}
            {result && (
              <div className="bg-brand-green-light border border-brand-green/20 rounded-xl px-4 py-3 text-sm">
                <p className="font-semibold text-brand-black dark:text-ink-50 mb-1">
                  {result.emailSent
                    ? `Email sent to ${inv.email} — expires ${formatDate(result.expires)}`
                    : `Email failed — share this link manually (expires ${formatDate(result.expires)}):`}
                </p>
                {!result.emailSent && (
                  <code className="break-all text-brand-green text-xs">{result.url}</code>
                )}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

export default function InviteTable({ invites }: { invites: Invite[] }) {
  if (invites.length === 0) {
    return (
      <div className="p-10 text-center text-sm text-gray-500">No invites yet.</div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm min-w-[540px]">
        <thead className="bg-stone-50 dark:bg-ink-750 text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
          <tr>
            <th className="text-left px-6 py-3">Client</th>
            <th className="text-left px-6 py-3">Status</th>
            <th className="text-left px-6 py-3">Sent</th>
            <th className="text-left px-6 py-3">Expires</th>
            <th className="text-left px-6 py-3"></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100 dark:divide-white/8">
          {invites.map((inv) => <InviteRow key={inv.id} inv={inv} />)}
        </tbody>
      </table>
    </div>
  );
}
