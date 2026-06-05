"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { requestInviteMagicLink } from "./actions";
import { logClientError } from "@/lib/log-client";

/**
 * Coach client / household invite acceptance — magic-link flow.
 * Mirrors SignInForm.tsx / SignupForm.tsx.
 */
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
  const [tosAccepted, setTosAccepted] = useState(false);
  const [tosError, setTosError] = useState(false);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(siteKey ? null : "dev");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!captchaToken) return;
    if (!tosAccepted) { setTosError(true); return; }
    setTosError(false);
    setStatus("loading");
    setErrorMsg("");

    // The confirm route redirects to /api/invites/redeem?token=... which marks
    // the invite redeemed. Token-hash (cookie-free) route — see /auth/confirm
    // for why we no longer use the PKCE /auth/callback.
    const redirectTo = `${window.location.origin}/auth/confirm?next=${encodeURIComponent(
      `/api/invites/redeem?token=${token}`
    )}`;

    // Send via the server action so Turnstile is verified app-side and the
    // invite is re-validated server-side. Supabase native CAPTCHA is off, so
    // a client-side signInWithOtp here would be an unprotected email-send.
    try {
      const result = await requestInviteMagicLink({
        token,
        redirectTo,
        ...(siteKey ? { captchaToken: captchaToken ?? undefined } : {}),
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
      logClientError("auth.invite_request_failed", e, { module: "auth.accept-invite" });
      setErrorMsg("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div className="text-center">
        <div className="w-10 h-10 rounded-full bg-brand-green flex items-center justify-center mx-auto mb-4">
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h1 className="text-xl font-bold text-brand-black mb-2">Check Your Inbox</h1>
        <p className="text-sm text-gray-600 leading-relaxed">
          We sent a sign-in link to <strong>{invite.email}</strong>. Click it to
          finish setting up your account.
        </p>
      </div>
    );
  }

  return (
    <>
      <h1 className="text-2xl font-bold text-brand-black mb-2">You&apos;re invited</h1>
      <p className="text-sm text-gray-600 leading-relaxed mb-8">
        Welcome! Click below and we&apos;ll send a sign-in link to{" "}
        <strong className="text-brand-black">{invite.email}</strong> so you can
        finish setting up your client portal.
      </p>

      <form onSubmit={handleSubmit} className="space-y-4">
        {status === "error" && errorMsg && (
          <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">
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
        <div className="space-y-1">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={tosAccepted}
              onChange={e => { setTosAccepted(e.target.checked); setTosError(false); }}
              className="mt-0.5 w-4 h-4 rounded border-stone-300 text-brand-green focus:ring-brand-green shrink-0"
              aria-describedby={tosError ? "tos-error" : undefined}
              aria-invalid={tosError}
            />
            <span className="text-xs text-gray-600 leading-relaxed">
              I agree to the{" "}
              <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
                Terms &amp; Conditions
              </a>{" "}
              and{" "}
              <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
                Privacy Policy
              </a>
              , including the use of Plaid to connect bank accounts and storage of my financial data.
            </span>
          </label>
          {tosError && (
            <p id="tos-error" className="text-xs text-rose-600 pl-7" role="alert">
              You must accept the Terms &amp; Conditions to continue.
            </p>
          )}
        </div>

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
            "Send my sign-in link →"
          )}
        </button>
      </form>
    </>
  );
}
