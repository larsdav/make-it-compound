import type { Metadata } from "next";

export const metadata: Metadata = { title: "Transactions", robots: { index: false, follow: false } };

export default function TransactionsPage() {
  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <h1 className="text-3xl font-bold text-brand-black mb-2">Transactions</h1>
      <p className="text-sm text-slate-600 mb-8">
        Every transaction from your linked accounts, automatically synced.
      </p>
      <div className="bg-white rounded-3xl shadow-sm p-10 text-center text-sm text-slate-500">
        Transaction sync arrives in Phase 3.
      </div>
    </div>
  );
}
