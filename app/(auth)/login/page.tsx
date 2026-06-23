import type { Metadata } from "next";
import Link from "next/link";
import SignInForm from "@/app/(auth)/auth/sign-in/SignInForm";
import { AUTH_LINK_ERRORS, AUTH_ERRORS } from "@/lib/errors/messages";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Log In",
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
  searchParams: Promise<{ next?: string; error?: string; eid?: string; mode?: string }>;
}) {
  const { next, error: errorCode, eid, mode } = await searchParams;

  // Copy lives in lib/errors/messages.ts so every auth surface shows the
  // same words for the same failure.
  const baseMessage = errorCode
    ? (AUTH_LINK_ERRORS[errorCode] ?? AUTH_ERRORS.linkFallback)
    : undefined;
  const initialError = baseMessage && eid ? `${baseMessage} (Ref: ${eid})` : baseMessage;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <Heading level={2} className="mb-2">Welcome Back</Heading>
        <p className="text-sm text-gray-600 leading-relaxed mb-8">
          Enter your email and we&apos;ll send you a sign-in link.
        </p>

        <SignInForm
          nextPath={next}
          initialError={initialError}
          initialMode={mode === "password" ? "password" : "link"}
        />

        <p className="text-xs text-gray-500 mt-8 text-center leading-relaxed">
          New here?{" "}
          <Link href="/signup" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
            Create an account
          </Link>
        </p>

        <p className="text-xs text-gray-500 mt-4 text-center leading-relaxed">
          By signing in you agree to our{" "}
          <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green underline underline-offset-2 hover:text-brand-gold transition-colors">Terms</a>{" "}
          and{" "}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green underline underline-offset-2 hover:text-brand-gold transition-colors">Privacy Policy</a>.
        </p>
      </div>
    </div>
  );
}
