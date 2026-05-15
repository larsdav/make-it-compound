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
  const { next, error } = await searchParams;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <h1 className="text-2xl font-bold text-brand-black mb-2">Welcome back</h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-8">
          Enter your email and we&apos;ll send you a magic link. No password needed.
        </p>

        <SignInForm nextPath={next} initialError={error} />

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
      </div>
    </div>
  );
}
