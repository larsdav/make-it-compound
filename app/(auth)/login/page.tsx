import type { Metadata } from "next";
import Link from "next/link";
import SignInForm from "@/app/(auth)/auth/sign-in/SignInForm";

export const metadata: Metadata = {
  title: "Log in",
  description: "Log in to Make It Compound — magic link, no password.",
  robots: { index: false, follow: false },
};

/**
 * New canonical login URL. Wraps the existing SignInForm.
 * /auth/sign-in remains live so existing magic-link emails still resolve.
 */
export default async function LoginPage({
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
        <h1 className="text-2xl font-bold text-brand-black mb-2">Welcome Back</h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-8">
          Enter your email and we&apos;ll send you a sign-in link.
        </p>

        <SignInForm nextPath={next} initialError={initialError} />

        <p className="text-xs text-slate-400 mt-8 text-center leading-relaxed">
          New here?{" "}
          <Link href="/signup" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
            Create an account
          </Link>
        </p>

        <p className="text-xs text-slate-400 mt-4 text-center leading-relaxed">
          By signing in you agree to our{" "}
          <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Terms</a>{" "}
          and{" "}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Privacy Policy</a>.
        </p>
      </div>
    </div>
  );
}
