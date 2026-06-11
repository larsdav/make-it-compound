"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Turnstile } from "@marsidev/react-turnstile";

export default function CoachConnectForm() {
  const router = useRouter();
  const [code, setCode]       = useState("");
  const [busy, setBusy]       = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(() =>
    !siteKey ? "dev" : null,
  );

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!captchaToken) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/coach/connect", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({
          code: code.trim().toUpperCase(),
          ...(siteKey && captchaToken && captchaToken !== "dev" ? { captchaToken } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError((data as { error?: string }).error ?? "Could not connect.");
        setBusy(false);
        return;
      }
      router.refresh();
    } catch {
      setError("Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label htmlFor="coach-code" className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">
          Coach Connection Code
        </label>
        <input
          id="coach-code"
          type="text"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="MIC-XXXXXX"
          maxLength={10}
          autoComplete="off"
          autoCapitalize="characters"
          className="w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm font-mono text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
        <p className="text-xs text-gray-400 mt-1">Your coach will share this code with you. It looks like MIC-XXXXXX.</p>
      </div>

      {error && (
        <p className="text-xs text-rose-600 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-3 py-2" role="alert">
          {error}
        </p>
      )}

      {siteKey && (
        <Turnstile
          siteKey={siteKey}
          onSuccess={(token) => setCaptchaToken(token)}
          onExpire={() => setCaptchaToken(null)}
          // Without onError a failed challenge leaves the token null and the
          // submit button permanently disabled with no message.
          onError={() => {
            setCaptchaToken(null);
            setError("Couldn't load the verification challenge. Refresh the page and try again.");
          }}
          options={{ theme: "light" }}
        />
      )}

      <p className="text-xs text-gray-400 leading-relaxed">
        By connecting, you grant your coach <strong>read-only</strong> access to your budgets, transactions, accounts, and goals. They cannot make changes to your data. You can disconnect at any time from this page.
      </p>
      <p className="text-xs text-gray-400 leading-relaxed">
        Coaches on this platform are not verified fiduciaries. Financial coaching is not regulated investment advice.
      </p>

      <button
        type="submit"
        disabled={busy || !code.trim() || !captchaToken}
        className="px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
      >
        {busy ? "Connecting…" : "Connect With My Coach"}
      </button>
    </form>
  );
}
