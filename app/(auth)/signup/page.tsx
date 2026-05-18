import type { Metadata } from "next";
import Link from "next/link";
import SignupForm from "./SignupForm";

export const metadata: Metadata = {
  title: "Sign up",
  description: "Create your Make It Compound account — 14-day free trial, no credit card required.",
};

export default function SignupPage() {
  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <h1 className="text-2xl font-bold text-brand-black mb-2">Start your free trial</h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-8">
          Track your money in one place. 14 days free, then $12/month or $108/year.
        </p>

        <SignupForm />

        <p className="text-xs text-slate-400 mt-8 text-center leading-relaxed">
          Already have an account?{" "}
          <Link href="/login" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
            Log in
          </Link>
        </p>

        <p className="text-xs text-slate-400 mt-4 text-center leading-relaxed">
          By creating an account you agree to our{" "}
          <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Terms</a>{" "}
          and{" "}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Privacy Policy</a>.
        </p>
      </div>
    </div>
  );
}
