import type { Metadata } from "next";
import ApplyForm from "./ApplyForm";

export const metadata: Metadata = {
  title: "Apply to coach on Compound",
  description: "Apply to join Compound for Coaches — a live, read-only view of every client's budget and transactions, so every session starts with facts.",
  alternates: { canonical: "/coaches/apply" },
};

export default function CoachApplyPage() {
  return (
    <main className="max-w-2xl mx-auto px-6 lg:px-10 py-16 lg:py-24">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Compound for Coaches</p>
        <h1 className="text-3xl lg:text-5xl font-bold text-brand-black leading-tight">Apply to join</h1>
        <p className="mt-4 text-base text-slate-600 leading-relaxed">
          Tell us about your practice. We review every application by hand and only approve coaches who can give their
          clients the kind of hands-on, evidence-based support Compound is built for.
        </p>
      </header>
      <ApplyForm />
    </main>
  );
}
