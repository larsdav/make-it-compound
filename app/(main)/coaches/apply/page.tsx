import type { Metadata } from "next";
import ApplyForm from "./ApplyForm";

export const metadata: Metadata = {
  title: "Sign up to coach on Compound",
  description: "Sign up for Compound for Coaches — a live, read-only view of every client's budget and transactions. Two minutes to your dashboard.",
  alternates: { canonical: "/coaches/apply" },
};

export default function CoachApplyPage() {
  // Marketing pages on this site are light-only — they force their own
  // background instead of inheriting the body's `dark:bg-gray-950`. Match
  // that so /coaches/apply renders identically to /contact, /about, etc
  // for users whose OS prefers dark mode.
  return (
    <section className="bg-brand-cream">
      <div className="max-w-2xl mx-auto px-6 lg:px-10 py-16 lg:py-24">
        <header className="mb-10">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Compound for Coaches</p>
          <h1 className="text-3xl lg:text-5xl font-bold text-brand-black leading-tight">Sign Up as a Coach</h1>
          <p className="mt-4 text-base text-slate-600 leading-relaxed">
            Tell us about your practice and you&apos;re in. We use this info to populate your directory profile and to
            understand who&apos;s building on Compound — no waiting list, no approval window. Pick a plan and start
            inviting clients today.
          </p>
        </header>
        <ApplyForm />
      </div>
    </section>
  );
}
