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
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error: errorCode } = await searchParams;

  const ERROR_MESSAGES: Record<string, string> = {
    link_invalid: "That sign-in link has expired or already been used. Request a new one below.",
    missing_code: "The sign-in link was incomplete. Please request a new one.",
  };
  const initialError = errorCode ? (ERROR_MESSAGES[errorCode] ?? "Something went wrong. Please try signing in again.") : undefined;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <h1 className="text-2xl font-bold text-brand-black mb-2">Welcome back</h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-8">
          Enter your email and we&apos;ll send you a magic link. No password needed.
        </p>

        <SignInForm nextPath={next} initialError={initialError} />

        <p className="text-xs text-slate-400 mt-8 text-center leading-relaxed">
          Client portal access is invite-only. If you&apos;re a coaching client and
          haven&apos;t received an invite,{" "}
          <a
            href="mailto:hello@makeitcompound.com"
            className="text-brand-green hover:text-brand-gold transition-colors"
          >
            reach out
          </a>
          .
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
