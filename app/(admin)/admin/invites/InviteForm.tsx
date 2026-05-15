"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Status = "idle" | "loading" | "success" | "error";

export default function InviteForm() {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value.trim();
    if (!email) return;

    setStatus("loading");
    setErrorMsg("");
    setInviteUrl("");

    const res = await fetch("/api/admin/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      setErrorMsg(data.error ?? "Couldn't create invite.");
      setStatus("error");
      return;
    }

    setInviteUrl(data.inviteUrl);
    setStatus("success");
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
      <input
        name="email"
        type="email"
        placeholder="client@example.com"
        autoComplete="off"
        required
        disabled={status === "loading"}
        className="flex-1 px-4 py-3 rounded-xl border border-stone-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
      />
      <button
        type="submit"
        disabled={status === "loading"}
        className="shrink-0 bg-brand-green text-white font-bold px-6 py-3 rounded-xl hover:bg-emerald-800 transition-colors text-sm disabled:opacity-50"
      >
        {status === "loading" ? "Creating…" : "Create invite"}
      </button>

      {status === "error" && errorMsg && (
        <p className="basis-full text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {errorMsg}
        </p>
      )}
      {status === "success" && inviteUrl && (
        <div className="basis-full bg-brand-green-light border border-brand-green/20 rounded-xl px-4 py-3 text-sm">
          <p className="font-semibold text-brand-black dark:text-white mb-1">Invite created — share this link:</p>
          <code className="break-all text-brand-green">{inviteUrl}</code>
        </div>
      )}
    </form>
  );
}
