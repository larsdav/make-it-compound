"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { requestMagicLink } from "./actions";
import { logClientError } from "@/lib/log-client";

/**
 * Sign-in — magic-link flow. Earlier this form ran a 6-digit OTP code
 * verification on top of the link; we reverted to link-only because the
 * link path is reliable across email clients while the 8-digit code that
 * Supabase generates in PKCE flow doesn't reliably verify via verifyOtp.
 *
 * The `verifyOtpCode` action stays in `./actions.ts` for future use (e.g.
 * if we move off PKCE or want a code-based fallback) — just not wired
 * from the UI right now.
 */
type Status = "idle" | "loading" | "sent" | "error";

export default function SignInForm({
  nextPath,
  initialError,
}: {
  nextPath?: string;
  initialError?: string;
}) {
  // Start in the error state when the server passed us a redirect-time
  // error (e.g. from /auth/callback). Without this the error block at
  // the bottom of the form never renders — its guard requires status ===
  // "error", which the page would otherwise never enter from a cold load.
  const [status, setStatus] = useState<Status>(initialError ? "error" : "idle");
  const [errorMsg, setErrorMsg] = useState(initialError ?? "");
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

    // Point at the token-hash confirm route (cookie-free) rather than the
    // PKCE /auth/callback. Always include a `?next=` so the Supabase email
    // template can append `&token_hash=…` to {{ .RedirectTo }} cleanly.
    const redirectTo = `${window.location.origin}/auth/confirm?next=${encodeURIComponent(
      nextPath ?? "/app",
    )}`;

    try {
      const result = await requestMagicLink({
        email,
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
      setStatus("sent");
    } catch (e) {
      // The server action threw rather than returning an { error } — a
      // dropped connection / aborted RPC mid-submit. Without this catch the
      // form would hang on the loading spinner forever. Reset to an error
      // state with a retry message so the user can try again.
      logClientError("auth.signin_request_failed", e, { module: "auth.sign-in" });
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
          We sent you a sign-in link. Click it to finish signing in. The link
          expires in 1 hour.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="email"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          Email address
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          disabled={status === "loading"}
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
          // Without onError a failed-to-load / errored challenge leaves the
          // token null and the submit button permanently disabled with no
          // message — a silent dead-end. Surface a retry message and clear
          // any stale token so the widget can re-issue one.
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
        className="w-full bg-brand-green dark:bg-pine-deep text-white font-bold py-3.5 px-6 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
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
          "Send sign-in link →"
        )}
      </button>
    </form>
  );
}
