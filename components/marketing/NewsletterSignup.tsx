"use client";

import { useState } from "react";
import { Turnstile } from "@marsidev/react-turnstile";
import { logClientError } from "@/lib/log-client";

/**
 * Public marketing newsletter signup — posts to /api/subscribe (ConvertKit).
 *
 * One component, three layouts so every marketing surface shares the same
 * capture logic, Turnstile handling, and success/error states:
 *   • variant="footer"  — compact, dark-on-dark for the site footer
 *   • variant="inline"  — a self-contained card for resources/blog bands
 *   • variant="hero"     — full-width band for the home page + /newsletter
 *
 * Turnstile: this is OUR own verified route (not a Supabase auth call), so the
 * server redeems the token via lib/turnstile.ts. We mirror SignupForm — emit
 * the "dev" sentinel when no site key is configured so dev/preview still work.
 */

type Variant = "footer" | "inline" | "hero";
type Status = "idle" | "loading" | "done" | "error";

interface Props {
  /** ConvertKit audience tag. Marketing site captures consumers by default. */
  audience?: "consumer" | "coach";
  /** Stored as the CK `signup_source` field — where the form lives. */
  source: string;
  variant?: Variant;
  /** Headline + sub copy for the hero/inline variants. */
  heading?: string;
  subheading?: string;
  className?: string;
}

export default function NewsletterSignup({
  audience = "consumer",
  source,
  variant = "inline",
  heading = "Money tips that actually compound",
  subheading = "Occasional, practical emails on budgeting, coaching, and building wealth. No spam, unsubscribe anytime.",
  className = "",
}: Props) {
  const dark = variant === "footer";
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

    try {
      const res = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          audience,
          signupSource: source,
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
      logClientError("newsletter.subscribe_failed", err, { module: "marketing.newsletter" });
      setErrorMsg("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  // ── Success state ──────────────────────────────────────────────────────────
  if (status === "done") {
    return (
      <div
        className={`${
          dark
            ? "text-paper/80"
            : "bg-brand-green-light border border-brand-green/20 rounded-2xl p-5 text-brand-black"
        } ${className}`}
        role="status"
      >
        <p className={`font-semibold ${dark ? "text-paper" : "text-brand-black"} mb-0.5`}>
          You&apos;re on the list 🎉
        </p>
        <p className={`text-sm ${dark ? "text-paper/70" : "text-gray-600"} leading-relaxed`}>
          Thanks for subscribing — we&apos;ll be in touch. Unsubscribe anytime.
        </p>
      </div>
    );
  }

  const inputClasses = dark
    ? "w-full px-4 py-3 rounded-xl border border-mint/25 bg-dark-900/60 text-paper placeholder:text-paper/40 text-sm focus:outline-none focus:ring-2 focus:ring-mint focus:border-transparent disabled:opacity-60"
    : "w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60";

  const buttonClasses = dark
    ? "shrink-0 bg-brand-gold text-brand-black font-semibold px-5 py-3 rounded-xl hover:bg-gold-light transition-colors text-sm min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed"
    : "shrink-0 bg-brand-green dark:bg-pine-deep text-white font-bold px-6 py-3 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed";

  const form = (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="flex flex-col sm:flex-row gap-3">
        <label htmlFor={`newsletter-email-${source}`} className="sr-only">
          Email address
        </label>
        <input
          id={`newsletter-email-${source}`}
          name="email"
          type="email"
          autoComplete="email"
          required
          disabled={status === "loading"}
          placeholder="you@example.com"
          className={inputClasses}
        />
        <button type="submit" disabled={status === "loading" || !captchaToken} className={buttonClasses}>
          {status === "loading" ? "Subscribing…" : "Subscribe"}
        </button>
      </div>

      {status === "error" && errorMsg && (
        <p
          className={`text-sm rounded-xl px-4 py-2.5 ${
            dark ? "text-rose-200 bg-rose-900/30" : "text-rose-600 bg-rose-50 border border-rose-200"
          }`}
          role="alert"
        >
          {errorMsg}
        </p>
      )}

      {siteKey && (
        <Turnstile
          siteKey={siteKey}
          onSuccess={(token) => setCaptchaToken(token)}
          onExpire={() => setCaptchaToken(null)}
          onError={() => {
            setCaptchaToken(null);
            setErrorMsg("Couldn't load the verification challenge. Refresh the page and try again.");
            setStatus("error");
          }}
          options={{ theme: dark ? "dark" : "light" }}
        />
      )}
    </form>
  );

  // ── Footer: just the form (heading handled by the footer column) ────────────
  if (variant === "footer") {
    return <div className={className}>{form}</div>;
  }

  // ── Inline / hero: heading + sub copy above the form ────────────────────────
  return (
    <div className={className}>
      <h3
        className={`font-bold leading-snug ${
          variant === "hero" ? "text-2xl lg:text-3xl text-white mb-3" : "text-lg text-brand-black mb-2"
        }`}
      >
        {heading}
      </h3>
      <p
        className={`leading-relaxed mb-6 ${
          variant === "hero" ? "text-white/70 max-w-lg" : "text-sm text-gray-600"
        }`}
      >
        {subheading}
      </p>
      {form}
    </div>
  );
}
