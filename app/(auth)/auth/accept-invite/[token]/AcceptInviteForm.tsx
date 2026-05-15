"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { createClient } from "@/lib/supabase/client";

type Status = "idle" | "loading" | "sent" | "error";

export default function AcceptInviteForm({
  invite,
  token,
}: {
  invite: { email: string; id: string };
  token: string;
}) {
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(siteKey ? null : "dev");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!captchaToken) return;
    setStatus("loading");
    setErrorMsg("");

    const supabase = createClient();

    // Send a magic link to the email on the invite. The callback redirects
    // to /api/invites/redeem?token=... which marks the invite redeemed.
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(
      `/api/invites/redeem?token=${token}`
    )}`;

    const { error } = await supabase.auth.signInWithOtp({
      email: invite.email,
      options: {
        emailRedirectTo: redirectTo,
        ...(siteKey ? { captchaToken } : {}),
      },
    });

    if (error) {
      setErrorMsg(error.message);
      setStatus("error");
      return;
    }
    setStatus("sent");
  }

  if (status === "sent") {
    return (
      <div className="text-center">
        <div className="w-10 h-10 rounded-full bg-brand-green flex items-center justify-center mx-auto mb-4">
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h1 className="text-xl font-bold text-brand-black mb-2">Check your inbox</h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          We sent a magic link to <strong>{invite.email}</strong>. Click it to
          finish setting up your account.
        </p>
      </div>
    );
  }

  return (
    <>
      <h1 className="text-2xl font-bold text-brand-black mb-2">You&apos;re invited</h1>
      <p className="text-sm text-slate-600 leading-relaxed mb-8">
        Welcome! Click below and we&apos;ll send a magic link to{" "}
        <strong className="text-brand-black">{invite.email}</strong> so you can
        finish setting up your client portal.
      </p>

      <form onSubmit={handleSubmit} className="space-y-4">
        {status === "error" && errorMsg && (
          <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
            {errorMsg}
          </p>
        )}
        {siteKey && (
          <Turnstile
            siteKey={siteKey}
            onSuccess={(token) => setCaptchaToken(token)}
            onExpire={() => setCaptchaToken(null)}
            options={{ theme: "light" }}
          />
        )}
        <button
          type="submit"
          disabled={status === "loading" || !captchaToken}
          className="w-full bg-brand-gold text-brand-black font-bold py-3.5 px-6 rounded-xl hover:bg-amber-400 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {status === "loading" ? (
            <>
              <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
              Sending link…
            </>
          ) : (
            "Send my magic link →"
          )}
        </button>
      </form>
    </>
  );
}
