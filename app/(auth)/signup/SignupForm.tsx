"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { requestSignupMagicLink, signupWithPassword } from "@/app/(auth)/auth/sign-in/actions";
import PasswordRequirements from "@/components/auth/PasswordRequirements";
import Input from "@/components/ui/Input";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import Select from "@/components/ui/Select";
import { HDYHAU_OPTIONS } from "@/lib/attribution";
import { passwordMeetsPolicy } from "@/lib/auth/password-policy";
import { logClientError } from "@/lib/log-client";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";

/**
 * Signup — magic-link flow by default (link in email, no in-app code entry),
 * with a "create a password" second door mirroring the /login toggle
 * (2026-06-12). Password signups still confirm via email (supabase.auth.signUp
 * sends a confirmation link through the same /auth/confirm route), so both
 * modes end on the same "check your inbox" state.
 * Mirrors SignInForm.tsx — see comments there for why we reverted from
 * code-based OTP back to magic-link.
 */
type Status = "idle" | "loading" | "sent" | "error";
type Mode = "link" | "password";

export default function SignupForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [mode, setMode] = useState<Mode>("link");
  const [errorMsg, setErrorMsg] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [newsletter, setNewsletter] = useState(false);
  const [hdyhau, setHdyhau] = useState("");
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(() =>
    !siteKey ? "dev" : null,
  );

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value.trim();
    if (!email || !captchaToken) return;
    if (mode === "password") {
      if (!passwordMeetsPolicy(password)) return;
      if (password !== confirm) {
        setErrorMsg("Passwords don't match.");
        setStatus("error");
        return;
      }
    }

    setStatus("loading");
    setErrorMsg("");

    // After auth, land in onboarding so first-time customers don't see the
    // gate logic flicker. Token-hash confirm route (cookie-free) — see
    // /auth/confirm for why we no longer use the PKCE /auth/callback.
    const redirectTo = `${window.location.origin}/auth/confirm?next=${encodeURIComponent("/app/onboarding")}`;

    const captcha =
      siteKey && captchaToken && captchaToken !== "dev" ? { captchaToken } : {};

    try {
      const attribution = hdyhau ? { hdyhau } : {};
      const result =
        mode === "password"
          ? await signupWithPassword({ email, password, redirectTo, newsletter, ...attribution, ...captcha })
          : await requestSignupMagicLink({ email, redirectTo, newsletter, ...attribution, ...captcha });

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
          {mode === "password"
            ? <>We sent you a confirmation link. Click it to activate your account and start your free {TRIAL_DAYS}-day trial.</>
            : <>We sent you a sign-up link. Click it to finish setting up your free {TRIAL_DAYS}-day trial.</>}
        </p>
      </div>
    );
  }

  const passwordReady =
    mode !== "password" || (passwordMeetsPolicy(password) && confirm.length > 0);

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Input
        label="Email address"
        id="email"
        name="email"
        type="email"
        autoComplete="email"
        required
        disabled={status === "loading"}
        placeholder="you@example.com"
        autoFocus
        enterKeyHint="next"
      />

      {mode === "password" && (
        <>
          <div>
            <Input
              label="Password"
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              disabled={status === "loading"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <div className="mt-2">
              <PasswordRequirements password={password} />
            </div>
          </div>
          <Input
            label="Repeat password"
            id="confirm-password"
            name="confirm-password"
            type="password"
            autoComplete="new-password"
            required
            disabled={status === "loading"}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={confirm.length > 0 && confirm !== password ? "Passwords don't match yet." : undefined}
          />
        </>
      )}

      {status === "error" && errorMsg && !(mode === "password" && password.length > 0 && confirm.length > 0 && password === confirm) && (
        <Alert variant="danger">{errorMsg}</Alert>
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

      <label className="flex items-start gap-2.5 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={newsletter}
          onChange={(e) => setNewsletter(e.target.checked)}
          disabled={status === "loading"}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-stone-300 text-brand-green focus:ring-brand-green"
        />
        <span className="text-xs text-gray-500 leading-relaxed">
          Send me occasional money tips and product news. Unsubscribe anytime.
        </span>
      </label>

      {/* De-emphasized below the required fields + newsletter checkbox — this
          is the only optional, non-essential field on the form and shouldn't
          compete visually with the CTA right below it (2026-07-10 UI audit).
          Field wiring (hdyhau state + submitted value) is unchanged. */}
      <details className="group">
        <summary className="inline-flex items-center gap-1 text-xs text-gray-400 cursor-pointer select-none list-none hover:text-gray-600 transition-colors">
          <span className="transition-transform group-open:rotate-90" aria-hidden="true">›</span>
          Add how you heard about us (optional)
        </summary>
        <div className="mt-2">
          <Select
            label="How did you hear about us?"
            value={hdyhau}
            onChange={(e) => setHdyhau(e.target.value)}
            disabled={status === "loading"}
          >
            <option value="">Select one…</option>
            {HDYHAU_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
      </details>

      <Button
        type="submit"
        variant="primary"
        fullWidth
        loading={status === "loading"}
        disabled={!captchaToken || !passwordReady}
      >
        {status === "loading"
          ? mode === "password" ? "Creating account…" : "Sending link…"
          : "Start Free Trial →"}
      </Button>

      <button
        type="button"
        onClick={() => {
          setMode(mode === "link" ? "password" : "link");
          setErrorMsg("");
          if (status === "error") setStatus("idle");
        }}
        className="w-full text-xs text-gray-500 hover:text-brand-green transition-colors text-center"
      >
        {mode === "link" ? "Create a password instead" : "Email me a sign-up link instead"}
      </button>

      <p className="text-xs text-gray-500 text-center">
        {TRIAL_DAYS} days free · no card required · cancel anytime
      </p>
    </form>
  );
}
