"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { requestSignupMagicLink, verifyOtpCode } from "@/app/(auth)/auth/sign-in/actions";

/**
 * Signup — email + 6-digit code. Same OTP flow as sign-in so new
 * customers don't run into the same PKCE / email-scanner issues that
 * killed the magic-link path.
 */
type Status = "idle" | "requesting" | "awaiting_code" | "verifying" | "error";

export default function SignupForm() {
  const [status, setStatus]   = useState<Status>("idle");
  const [email, setEmail]     = useState("");
  const [code, setCode]       = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(() =>
    !process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ? "dev" : null,
  );

  async function handleRequest(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!email.trim() || !captchaToken) return;

    setStatus("requesting");
    setErrorMsg("");

    // After auth, land in onboarding so first-time customers don't see
    // the gate logic flicker.
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent("/app/onboarding")}`;

    const result = await requestSignupMagicLink({
      email: email.trim(),
      redirectTo,
      // Forward only real Turnstile tokens; the "dev" placeholder used
      // when no site key is configured isn't a valid Supabase value.
      ...(siteKey && captchaToken && captchaToken !== "dev" ? { captchaToken } : {}),
    });
    if (result?.error) {
      setErrorMsg(result.error);
      setStatus("error");
      return;
    }
    setStatus("awaiting_code");
  }

  async function handleVerify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (code.length !== 6) {
      setErrorMsg("Enter the 6-digit code from the email.");
      return;
    }
    setStatus("verifying");
    setErrorMsg("");

    const result = await verifyOtpCode({ email: email.trim(), token: code });
    if (result?.error) {
      setErrorMsg(result.error);
      setStatus("awaiting_code");
      return;
    }
    window.location.href = "/app/onboarding";
  }

  // ── Code entry screen ─────────────────────────────────────────────────
  if (status === "awaiting_code" || status === "verifying") {
    return (
      <form onSubmit={handleVerify} className="space-y-4">
        <div className="bg-brand-green-light border border-brand-green/20 rounded-xl p-4 text-sm text-slate-700">
          We sent a 6-digit code to <strong>{email}</strong>. Enter it below to start your free 14-day trial.
        </div>

        <div>
          <label htmlFor="otp" className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5">
            6-digit code
          </label>
          <input
            id="otp"
            name="otp"
            inputMode="numeric"
            pattern="\d{6}"
            autoComplete="one-time-code"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            disabled={status === "verifying"}
            className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black text-center text-2xl font-mono tracking-[0.5em] placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
            placeholder="••••••"
            autoFocus
          />
        </div>

        {errorMsg && (
          <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3" role="alert">
            {errorMsg}
          </p>
        )}

        <button
          type="submit"
          disabled={status === "verifying" || code.length !== 6}
          className="w-full bg-brand-green text-white font-bold py-3.5 px-6 rounded-xl hover:bg-emerald-800 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {status === "verifying" ? (
            <>
              <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
              Verifying…
            </>
          ) : (
            "Start free trial →"
          )}
        </button>

        <button
          type="button"
          onClick={() => { setCode(""); setErrorMsg(""); setStatus("idle"); }}
          className="w-full text-xs text-slate-500 hover:text-brand-black transition-colors"
        >
          Use a different email
        </button>

        <p className="text-xs text-slate-500 text-center">
          14 days free · no credit card required
        </p>
      </form>
    );
  }

  // ── Email entry screen ────────────────────────────────────────────────
  return (
    <form onSubmit={handleRequest} className="space-y-4">
      <div>
        <label htmlFor="email" className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5">
          Email address
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          disabled={status === "requesting"}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
        />
      </div>

      {status === "error" && errorMsg && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3" role="alert">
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
        disabled={status === "requesting" || !captchaToken}
        className="w-full bg-brand-green text-white font-bold py-3.5 px-6 rounded-xl hover:bg-emerald-800 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {status === "requesting" ? "Sending code…" : "Send sign-up code →"}
      </button>

      <p className="text-xs text-slate-500 text-center">
        14 days free · no credit card required
      </p>
    </form>
  );
}
