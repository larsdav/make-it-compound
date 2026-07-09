"use client";

import { useState } from "react";
import Link from "next/link";
import { Turnstile } from "@marsidev/react-turnstile";
import { logClientError } from "@/lib/log-client";

/**
 * Coach lead-magnet capture for /coaches/toolkit ("The Financial Coach's
 * Client Onboarding Kit"). Posts to the same public /api/subscribe route as
 * NewsletterSignup — a Resend contact stamped `audience="coach"` +
 * `signup_source="coach-toolkit"`, opted into the Newsletter topic — but
 * captures a first name too and, on success, links straight to the ungated
 * kit page (/coaches/toolkit/kit) instead of showing a file download. SOFT
 * gate by design, like the other lead magnets: capture is the point, not DRM.
 *
 * Turnstile handling mirrors NewsletterSignup: this is OUR own verified route
 * (not a Supabase auth call), the server redeems the token via
 * lib/turnstile.ts; we emit the "dev" sentinel when no site key is configured
 * so dev/preview still work.
 */

type Status = "idle" | "loading" | "done" | "error";

export default function ToolkitSignupForm({ className = "" }: { className?: string }) {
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
    const firstName = (form.elements.namedItem("firstName") as HTMLInputElement).value.trim();
    if (!email) return;
    // Never hard-disable the CTA on captcha state — if the widget is slow or
    // failed to mount (e.g. the Next 16.2.6 dev hydration bug), say so instead
    // of leaving a mysteriously gray button.
    if (!captchaToken) {
      setErrorMsg(
        "The security check is still loading — give it a second and try again. If this persists, refresh the page.",
      );
      setStatus("error");
      return;
    }

    setStatus("loading");
    setErrorMsg("");

    try {
      const res = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          ...(firstName ? { firstName } : {}),
          audience: "coach",
          signupSource: "coach-toolkit",
          ...(captchaToken && captchaToken !== "dev" ? { captchaToken } : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setErrorMsg(body.error || "Something went wrong. Please try again.");
        setStatus("error");
        return;
      }
      setStatus("done");
    } catch (err) {
      logClientError("coach_toolkit.subscribe_failed", err, { module: "marketing.coach-toolkit" });
      setErrorMsg("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  // ── Success state — hand them the kit right away ────────────────────────────
  if (status === "done") {
    return (
      <div
        className={`bg-brand-green-light border border-brand-green/20 rounded-2xl p-6 text-brand-black ${className}`}
        role="status"
      >
        <p className="font-bold text-lg mb-1">You&apos;re in — the kit is ready 🎉</p>
        <p className="text-sm text-gray-600 leading-relaxed mb-4">
          Open it now and print or save it as a PDF for your next client intake.
        </p>
        <Link
          href="/coaches/toolkit/kit"
          className="inline-block bg-brand-green text-white font-bold px-6 py-3 rounded-xl hover:bg-emerald-800 transition-colors text-sm"
        >
          Open the Client Onboarding Kit →
        </Link>
      </div>
    );
  }

  const inputClasses =
    "w-full px-4 py-3 rounded-xl border border-stone-200 bg-white text-brand-black placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60";

  return (
    <form onSubmit={handleSubmit} className={`space-y-3 ${className}`}>
      <div className="flex flex-col sm:flex-row gap-3">
        <label htmlFor="toolkit-first-name" className="sr-only">
          First name
        </label>
        <input
          id="toolkit-first-name"
          name="firstName"
          type="text"
          autoComplete="given-name"
          maxLength={60}
          disabled={status === "loading"}
          placeholder="First name"
          className={inputClasses}
        />
        <label htmlFor="toolkit-email" className="sr-only">
          Email address
        </label>
        <input
          id="toolkit-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          disabled={status === "loading"}
          placeholder="you@example.com"
          className={inputClasses}
        />
      </div>
      <button
        type="submit"
        disabled={status === "loading"}
        className="w-full sm:w-auto bg-brand-green text-white font-bold px-8 py-3 rounded-xl hover:bg-emerald-800 transition-colors text-sm min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {status === "loading" ? "Sending…" : "Send Me The Kit"}
      </button>

      {status === "error" && errorMsg && (
        <p
          className="text-sm rounded-xl px-4 py-2.5 text-rose-600 bg-rose-50 border border-rose-200"
          role="alert"
        >
          {errorMsg}
        </p>
      )}

      {siteKey && (
        <Turnstile
          siteKey={siteKey}
          onSuccess={(token) => {
            setCaptchaToken(token);
            // Clear the "security check is still loading" nudge once it lands.
            setErrorMsg((msg) => {
              if (msg.startsWith("The security check is still loading")) {
                setStatus("idle");
                return "";
              }
              return msg;
            });
          }}
          onExpire={() => setCaptchaToken(null)}
          onError={() => {
            setCaptchaToken(null);
            setErrorMsg("Couldn't load the verification challenge. Refresh the page and try again.");
            setStatus("error");
          }}
          options={{ theme: "light" }}
        />
      )}

      <p className="text-xs text-gray-500 leading-relaxed">
        Free forever. We&apos;ll also send occasional coaching-practice tips — unsubscribe anytime.
      </p>
    </form>
  );
}
