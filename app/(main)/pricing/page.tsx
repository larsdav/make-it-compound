import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Simple monthly and annual plans for Make It Compound. Start with a 14-day free trial — no credit card required.",
  alternates: { canonical: "/pricing" },
};

/**
 * STUB — Section 10 of the SaaS pivot replaces this with the real pricing
 * page (two plans, FAQ, Stripe Checkout CTA). For now this exists so the
 * subscription gate has somewhere to send users whose subscription is
 * cancelled / paused / missing.
 */
export default function PricingPage() {
  return (
    <div className="min-h-screen bg-brand-cream flex items-center justify-center px-6 py-16">
      <div className="max-w-lg w-full text-center">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">Coming soon</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black mb-4">
          Pricing &amp; plans
        </h1>
        <p className="text-slate-600 leading-relaxed mb-8">
          We&apos;re finalising our self-serve plans. In the meantime, if your
          access has lapsed and you&apos;d like to keep using Make It Compound,
          get in touch and we&apos;ll sort you out.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Link
            href="/contact"
            className="px-6 py-3 bg-brand-green text-white rounded-xl font-semibold text-sm hover:bg-brand-green/90 transition-colors"
          >
            Contact us
          </Link>
          <Link
            href="/"
            className="px-6 py-3 border border-stone-200 text-brand-black rounded-xl font-semibold text-sm hover:bg-white transition-colors"
          >
            Back to home
          </Link>
        </div>
      </div>
    </div>
  );
}
