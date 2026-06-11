"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { requestSignupMagicLink } from "@/app/(auth)/auth/sign-in/actions";
import { logClientError } from "@/lib/log-client";

/**
 * Signup — magic-link flow (link in email, no in-app code entry).
 * Mirrors SignInForm.tsx — see comments there for why we reverted from
 * code-based OTP back to magic-link.
 */
type Status = "idle" | "loading" | "sent" | "error";

export default function SignupForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(() =>
    !siteKey ? "dev" : null,
  );

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value.trim();
    if (!email || !captchaToken) return;

    setStatus("loading");
    setErrorMsg("");

    // After auth, land in onboarding so first-time customers don't see the
    // gate logic flicker. Token-hash confirm route (cookie-free) — see
    // /auth/confirm for why we no longer use the PKCE /auth/callback.
    const redirectTo = `${window.location.origin}/auth/confirm?next=${encodeURIComponent("/app/onboarding")}`;

    try {
      const result = await requestSignupMagicLink({
        email,
        redirectTo,
        ...(siteKey && captchaToken && captchaToken !== "dev" ? { captchaToken } : {}),
      });

      if (result?.error) {
        setErrorMsg(result.error);
        setStatus("error");
        return;
      }
      setStatus("sent");
    } catch (e) {
      // Server action threw (dropped connection / aborted RPC) — reset out of
      // the loading spinner so the user isn't stuck. See SignInForm.
      logClientError("auth.signup_request_failed", e, { module: "auth.signup" });
      setErrorMsg("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div className="bg-brand-green-light border border-brand-green/20 rounded-xl p-5 text-center">
        <div className="w-10 h-10 rounded-full bg-brand-green flex items-center justify-center mx-auto mb-3">
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <p className="font-semibold text-brand-black mb-1">Check your inbox</p>
        <p className="text-sm text-gray-600 leading-relaxed">
          We sent you a sign-up link. Click it to finish setting up your free 7-day trial.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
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
          disabled={status === "loading"}
          placeholder="you@example.com"
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
        />
      </div>

      {status === "error" && errorMsg && (
        <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3" role="alert">
          {errorMsg}
        </p>
      )}

      {siteKey && (
        <Turnstile
          siteKey={siteKey}
          onSuccess={(token) => setCaptchaToken(token)}
          onExpire={() => setCaptchaToken(null)}
          // See SignInForm — without onError a failed challenge silently
          // disables submit with no message.
          onError={() => {
            setCaptchaToken(null);
            setErrorMsg("Couldn't load the verification challenge. Refresh the page and try again.");
            setStatus("error");
          }}
          options={{ theme: "light" }}
        />
      )}

      <button
        type="submit"
        disabled={status === "loading" || !captchaToken}
        className="w-full bg-brand-green dark:bg-pine-deep text-white font-bold py-3.5 px-6 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {status === "loading" ? "Sending link…" : "Start Free Trial →"}
      </button>

      <p className="text-xs text-gray-500 text-center">
        7 days free · no credit card required
      </p>
    </form>
  );
}
