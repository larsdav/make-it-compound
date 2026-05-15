import type { Metadata } from "next";

export const metadata: Metadata = { title: "Budget", robots: { index: false, follow: false } };

export default function BudgetPage() {
  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <h1 className="text-3xl font-bold text-brand-black mb-2">Budget</h1>
      <p className="text-sm text-slate-600 mb-8">
        Set monthly spending targets by category. Your transactions feed in automatically.
      </p>
      <div className="bg-white rounded-3xl shadow-sm p-10 text-center text-sm text-slate-500">
        Budget tool arrives in Phase 4.
      </div>
    </div>
  );
}
