import type { Metadata } from "next";
import SignInForm from "./SignInForm";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to your Make It Compound client portal.",
  robots: { index: false, follow: false },
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; eid?: string }>;
}) {
  const { next, error: errorCode, eid } = await searchParams;

  // Per-code copy gives the user one concrete next step instead of a
  // generic "something broke" — distinct messages keep support load down
  // because most "doesn't work" reports map to one of these.
  const ERROR_MESSAGES: Record<string, string> = {
    link_invalid:        "That sign-in link couldn't be verified. Request a new one below.",
    link_expired:        "That sign-in link expired. Links are valid for 1 hour — request a new one below.",
    link_already_used:   "That sign-in link has already been used. Request a fresh one below.",
    link_cross_browser:  "Open the email in the same browser where you requested the link. If your mail app previews links, open it in a real browser tab and request a new one below.",
    link_state_lost:     "Your browser dropped the secure session for that link. Open this page in a normal (non-incognito) tab in the same browser, then request a new one.",
    missing_code:        "The sign-in link was incomplete. Please request a new one.",
  };
  const baseMessage = errorCode
    ? (ERROR_MESSAGES[errorCode] ?? "Something went wrong. Please try signing in again.")
    : undefined;
  // Append the correlation id so a user filing a support ticket can quote
  // it and we can grep wrangler tail or Supabase logs for the matching
  // entry. Eight chars is enough — collisions on the same day are tolerable.
  const initialError = baseMessage && eid
    ? `${baseMessage} (Ref: ${eid})`
    : baseMessage;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <h1 className="text-2xl font-bold text-brand-black mb-2">Welcome Back</h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-8">
          Enter your email and we&apos;ll send you a sign-in link. No password needed.
        </p>

        <SignInForm nextPath={next} initialError={initialError} />

        <p className="text-xs text-slate-400 mt-8 text-center leading-relaxed">
          New here?{" "}
          <a href="/signup" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
            Create an account
          </a>
        </p>

        <p className="text-xs text-slate-400 mt-4 text-center leading-relaxed">
          By signing in you agree to our{" "}
          <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">
            Terms &amp; Conditions
          </a>{" "}
          and{" "}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">
            Privacy Policy
          </a>
          .
        </p>
      </div>
    </div>
  );
}
