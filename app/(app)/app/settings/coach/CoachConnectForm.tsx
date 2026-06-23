"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Turnstile } from "@marsidev/react-turnstile";
import Input from "@/components/ui/Input";
import Button from "@/components/ui/Button";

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
      <Input
        id="coach-code"
        type="text"
        label="Coach Connection Code"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder="MIC-XXXXXX"
        maxLength={10}
        autoComplete="off"
        autoCapitalize="characters"
        className="font-mono"
        hint="Your coach will share this code with you. It looks like MIC-XXXXXX."
      />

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

      <Button
        type="submit"
        variant="primary"
        size="sm"
        loading={busy}
        disabled={!code.trim() || !captchaToken}
      >
        {busy ? "Connecting…" : "Connect With My Coach"}
      </Button>
    </form>
  );
}
