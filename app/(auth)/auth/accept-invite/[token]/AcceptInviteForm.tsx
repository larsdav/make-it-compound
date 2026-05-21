"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { createClient } from "@/lib/auth/client";

/**
 * Coach client / household invite acceptance — same OTP-code flow as
 * sign-in / signup. No PKCE link click required, immune to email-scanner
 * prefetch.
 *
 * After successful verification we redirect to the invite-redeem endpoint
 * which marks the invite consumed and routes the user to the right portal.
 */
type Status = "idle" | "requesting" | "awaiting_code" | "verifying" | "error";

export default function AcceptInviteForm({
  invite,
  token,
}: {
  invite: { email: string; id: string };
  token: string;
}) {
  const [status, setStatus]     = useState<Status>("idle");
  const [code, setCode]         = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [tosAccepted, setTosAccepted] = useState(false);
  const [tosError, setTosError] = useState(false);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(siteKey ? null : "dev");

  const supabase = createClient();
  const redeemPath = `/api/invites/redeem?token=${token}`;

  async function handleRequest(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!captchaToken) return;
    if (!tosAccepted) { setTosError(true); return; }
    setTosError(false);
    setStatus("requesting");
    setErrorMsg("");

    // emailRedirectTo is still sent so the link in the email works as a
    // fallback. The visible UI pushes users to type the code instead.
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(redeemPath)}`;

    const { error } = await supabase.auth.signInWithOtp({
      email:   invite.email,
      options: {
        emailRedirectTo: redirectTo,
        ...(siteKey ? { captchaToken } : {}),
      },
    });

    if (error) {
      setErrorMsg("Couldn't send the code. Please try again or contact support.");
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

    const { error } = await supabase.auth.verifyOtp({
      email: invite.email,
      token: code,
      type:  "email",
    });
    if (error) {
      setErrorMsg("Code is invalid or has expired. Request a new one.");
      setStatus("awaiting_code");
      return;
    }
    // Verified — route through invite-redeem so the row gets marked consumed.
    window.location.href = redeemPath;
  }

  // ── Code entry screen ─────────────────────────────────────────────────
  if (status === "awaiting_code" || status === "verifying") {
    return (
      <>
        <h1 className="text-2xl font-bold text-brand-black mb-2">Check your inbox</h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-6">
          We sent a 6-digit code to <strong className="text-brand-black">{invite.email}</strong>.
        </p>

        <form onSubmit={handleVerify} className="space-y-4">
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
            className="w-full bg-brand-gold text-brand-black font-bold py-3.5 px-6 rounded-xl hover:bg-amber-400 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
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
              "Accept invite →"
            )}
          </button>
        </form>
      </>
    );
  }

  // ── Request screen ────────────────────────────────────────────────────
  return (
    <>
      <h1 className="text-2xl font-bold text-brand-black mb-2">You&apos;re invited</h1>
      <p className="text-sm text-slate-600 leading-relaxed mb-8">
        Welcome! Click below and we&apos;ll send a 6-digit sign-in code to{" "}
        <strong className="text-brand-black">{invite.email}</strong> so you can
        finish setting up your client portal.
      </p>

      <form onSubmit={handleRequest} className="space-y-4">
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
            <span className="text-xs text-slate-600 leading-relaxed">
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
          disabled={status === "requesting" || !captchaToken}
          className="w-full bg-brand-gold text-brand-black font-bold py-3.5 px-6 rounded-xl hover:bg-amber-400 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {status === "requesting" ? (
            <>
              <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
              Sending code…
            </>
          ) : (
            "Send sign-in code →"
          )}
        </button>
      </form>
    </>
  );
}
