import type { Metadata } from "next";

export const metadata: Metadata = { title: "Goals", robots: { index: false, follow: false } };

export default function GoalsPage() {
  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <h1 className="text-3xl font-bold text-brand-black mb-2">Goals & debts</h1>
      <p className="text-sm text-slate-600 mb-8">
        Savings goals, emergency fund progress, and debt payoff plans.
      </p>
      <div className="bg-white rounded-3xl shadow-sm p-10 text-center text-sm text-slate-500">
        Goals & debt tracking arrive in Phase 5.
      </div>
    </div>
  );
}
