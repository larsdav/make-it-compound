"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Status = "idle" | "loading" | "success" | "error";

const inputCls =
  "w-full px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60";

export default function InviteForm() {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [result, setResult] = useState<{ inviteUrl: string; emailSent: boolean } | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const get = (name: string) =>
      (form.elements.namedItem(name) as HTMLInputElement).value.trim();

    const email         = get("email");
    const first_name    = get("first_name");
    const last_name     = get("last_name");
    const household_size = get("household_size");

    if (!email) return;

    setStatus("loading");
    setErrorMsg("");
    setResult(null);

    const res = await fetch("/api/admin/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, first_name, last_name, household_size }),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      setErrorMsg(data.error ?? "Couldn't create invite.");
      setStatus("error");
      return;
    }

    setResult({ inviteUrl: data.inviteUrl, emailSent: data.emailSent ?? false });
    setStatus("success");
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {/* Name row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
            First name
          </label>
          <input
            name="first_name"
            type="text"
            placeholder="Jane"
            autoComplete="off"
            disabled={status === "loading"}
            className={inputCls}
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
            Last name
          </label>
          <input
            name="last_name"
            type="text"
            placeholder="Smith"
            autoComplete="off"
            disabled={status === "loading"}
            className={inputCls}
          />
        </div>
      </div>

      {/* Email + household row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
            Email <span className="text-rose-500">*</span>
          </label>
          <input
            name="email"
            type="email"
            placeholder="jane@example.com"
            autoComplete="off"
            required
            disabled={status === "loading"}
            className={inputCls}
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
            Household size
          </label>
          <input
            name="household_size"
            type="number"
            min={1}
            max={20}
            placeholder="e.g. 4"
            disabled={status === "loading"}
            className={inputCls}
          />
        </div>
      </div>

      {/* Submit */}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={status === "loading"}
          className="bg-brand-green text-white font-bold px-7 py-2.5 rounded-xl hover:bg-emerald-800 transition-colors text-sm disabled:opacity-50"
        >
          {status === "loading" ? "Creating…" : "Create invite"}
        </button>
      </div>

      {/* Feedback */}
      {status === "error" && errorMsg && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {errorMsg}
        </p>
      )}
      {status === "success" && result && (
        <div className="bg-brand-green-light border border-brand-green/20 rounded-xl px-4 py-3 text-sm">
          {result.emailSent ? (
            <p className="font-semibold text-brand-black dark:text-white">
              ✓ Invite email sent successfully.
            </p>
          ) : (
            <>
              <p className="font-semibold text-brand-black dark:text-white mb-1">
                Invite created — share this link with the client:
              </p>
              <code className="break-all text-brand-green text-xs">{result.inviteUrl}</code>
            </>
          )}
        </div>
      )}
    </form>
  );
}
